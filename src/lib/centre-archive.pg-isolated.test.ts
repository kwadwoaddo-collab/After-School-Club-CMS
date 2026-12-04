import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { and, eq } from 'drizzle-orm';

const mocks = vi.hoisted(() => ({ session: vi.fn(), createBooking: vi.fn(), slots: vi.fn(), reminderSend: vi.fn(), invoiceSend: vi.fn(), errors: [] as unknown[] }));
vi.mock('@/lib/session', () => ({ getApiSession: mocks.session, requireTenantSession: mocks.session }));
vi.mock('resend', () => ({ Resend: class { emails = { send: mocks.reminderSend }; } }));
vi.mock('@/lib/cron-auth', () => ({ verifyCronAuthorization: () => ({ authorized: true }) }));
vi.mock('@/app/api/cron/broadcasts/route', () => ({ verifyCronAuthorization: () => ({ authorized: true }) }));
vi.mock('@/features/finance/invoice-email-status', () => ({ sendAuditedInvoiceEmail: mocks.invoiceSend, readInvoiceEmailStatus: vi.fn() }));
vi.mock('@/lib/permissions', () => ({ getUserAccessibleCentreIds: vi.fn() }));
vi.mock('@/lib/db-notifications', () => ({ notifyOwners: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: (...args: unknown[]) => { mocks.errors.push(args.map(a => a instanceof Error ? { message: a.message.slice(0, 70), cause: (a.cause as Error)?.message } : a)); }, warn: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/services/booking', () => ({ BookingService: class { createBooking = mocks.createBooking; } }));
vi.mock('@/lib/services/availability', () => ({ AvailabilityService: class { getAvailableSlots = mocks.slots; } }));
vi.mock('@/lib/rate-limit', () => ({ apiRateLimit: {}, checkRateLimit: vi.fn(async () => ({ success: true })), getClientIP: () => '127.0.0.1' }));
vi.mock('@/lib/services/email-outbox', () => ({ captureEntryBudget: vi.fn(), registerFastPathAfterCommit: vi.fn() }));

import { db, client } from '@/db';
import { centres, organisations, orgMemberships, users, auditEvents, parents, invoices, bookings, billingConfigs } from '@/db/schema';
import { archiveCentreInTransaction } from './centre-archive';
import { assertCentreActive } from './centre-active';
import { POST as archive } from '@/app/api/centres/[id]/archive/route';
import { POST as restore } from '@/app/api/centres/[id]/restore/route';
import { GET as impact } from '@/app/api/centres/[id]/archive-impact/route';
import { POST as reminders } from '@/app/api/cron/reminders/route';
import { POST as billing } from '@/app/api/cron/billing/route';
import { createInvoice, resendInvoiceEmail, issueDraftInvoice } from '@/features/finance/actions';
import { POST as booking } from '@/app/api/bookings/route';
import { GET as availability } from '@/app/api/availability/route';

const request = (id: string, action: string, body?: unknown, origin = 'http://localhost') => new NextRequest(
    `http://localhost/api/centres/${id}/${action}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) },
);
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
async function fixture(role = 'ORG_OWNER', name = 'Synthetic centre') {
    const orgId = randomUUID(), userId = randomUUID(), id = randomUUID(), other = randomUUID();
    await db.insert(organisations).values({ id: orgId, name: `Synthetic ${orgId}`, slug: orgId, approvalStatus: 'ACTIVE' });
    await db.insert(users).values({ id: userId, organisationId: orgId, email: `${userId}@example.invalid`, role: 'ORG_OWNER' });
    await db.insert(orgMemberships).values({ userId, organisationId: orgId, role: (role === 'PARENT' ? 'TUTOR' : role) as 'ORG_OWNER' });
    await db.insert(centres).values([{ id, organisationId: orgId, name, slug: id }, { id: other, organisationId: orgId, name: 'Retained centre', slug: other }]);
    mocks.session.mockResolvedValue({ user: { id: userId, organisationId: orgId, role } });
    return { orgId, userId, id, other, name };
}
const args = (f: Awaited<ReturnType<typeof fixture>>, id = f.id) => ({ organisationId: f.orgId, userId: f.userId, centre: { id, name: f.name }, reason: 'Never retain this private text', acknowledgeOpenItems: true });

beforeAll(async () => {
    // Fresh disposable local database only; fail if populated. No production environment files are loaded.
    const [{ n }] = await client`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`;
    if (n !== 0) throw new Error('Integration database must be fresh and empty');
    const ddl = execFileSync(process.execPath, ['node_modules/drizzle-kit/bin.cjs', 'export', '--dialect', 'postgresql', '--schema', './src/db/schema.ts', '--sql'], { encoding: 'utf8' });
    // Bootstrap the pre-0041 schema without dropping anything, then execute the actual additive migration twice.
    const oldSchema = ddl.replace(/CREATE TABLE "centres" \([\s\S]*?\n\);/, table => table.split('\n').filter(line => !/^\s*"(archived_at|archived_by|archive_reason)"/.test(line)).join('\n'));
    await client.unsafe(oldSchema);
    const migration = readFileSync('drizzle/0041_centre_archive.sql', 'utf8');
    if (/\b(DROP|TRUNCATE|DELETE)\b/i.test(migration)) throw new Error('Migration must be additive only');
    await client.begin(async tx => { await tx`SET LOCAL lock_timeout = '3s'`; await tx.unsafe(migration); });
    await client.begin(async tx => { await tx`SET LOCAL lock_timeout = '3s'`; await tx.unsafe(migration); });
    const columns = await client`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'centres' AND column_name IN ('archived_at','archived_by','archive_reason')`;
    expect(columns).toHaveLength(3);
    expect(columns.every(c => c.is_nullable === 'YES')).toBe(true);
    // Deliberately fail only a synthetic restore audit; this proves the real update rolls back.
    await client.unsafe(`CREATE FUNCTION reject_synthetic_restore() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event_type = 'centre_restored' AND NEW.event_data::jsonb->>'centreName' = 'AuditFailure' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF;
      RETURN NEW; END $$;
      CREATE TRIGGER synthetic_restore_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_synthetic_restore();`);
}, 30000);
afterAll(async () => { await client.end(); });

describe('centre archive on disposable PostgreSQL (real routes, locks and audit writes)', () => {
    it.each(['MANAGER', 'TUTOR', 'FRONT_DESK', 'PARENT'])('rejects role %s', async role => {
        const f = await fixture(role);
        expect((await archive(request(f.id, 'archive', { confirmName: f.name }), ctx(f.id))).status).toBe(403);
    });
    it('rejects a stale owner token using live membership', async () => {
        const f = await fixture('MANAGER');
        mocks.session.mockResolvedValue({ user: { id: f.userId, organisationId: f.orgId, role: 'ORG_OWNER' } });
        expect((await archive(request(f.id, 'archive', { confirmName: f.name }), ctx(f.id))).status).toBe(403);
    });
    it('enforces tenant boundary for all three routes', async () => {
        const foreign = await fixture();
        await fixture();
        expect((await archive(request(foreign.id, 'archive', { confirmName: foreign.name }), ctx(foreign.id))).status).toBe(404);
        expect((await restore(request(foreign.id, 'restore'), ctx(foreign.id))).status).toBe(404);
        expect((await impact(request(foreign.id, 'archive-impact'), ctx(foreign.id))).status).toBe(404);
    });
    it('enforces Origin and typed confirmation', async () => {
        const f = await fixture();
        expect((await archive(request(f.id, 'archive', { confirmName: f.name }, 'https://foreign.invalid'), ctx(f.id))).status).toBe(403);
        expect((await restore(request(f.id, 'restore', undefined, 'https://foreign.invalid'), ctx(f.id))).status).toBe(403);
        expect((await archive(request(f.id, 'archive', { confirmName: 'wrong' }), ctx(f.id))).status).toBe(400);
    });
    it('serialises two concurrent archives: exactly one succeeds; keeps one active', async () => {
        const f = await fixture();
        const outcomes = await Promise.all([archiveCentreInTransaction(args(f)), archiveCentreInTransaction(args(f, f.other))]);
        expect(outcomes.map(o => o.kind).sort()).toEqual(['archived', 'last-active-centre']);
        const rows = await db.query.centres.findMany({ where: eq(centres.organisationId, f.orgId) });
        expect(rows.filter(c => !c.archivedAt)).toHaveLength(1);
        const events = await db.query.auditEvents.findMany({ where: eq(auditEvents.organisationId, f.orgId) });
        expect(events).toHaveLength(1);
        expect(JSON.parse(events[0].eventData!)).not.toHaveProperty('reason');
        expect(rows.every(c => c.archiveReason === null)).toBe(true);
    });
    it('completes twelve independent concurrent archives without exhausting the ten-connection pool', async () => {
        const fixtures = await Promise.all(Array.from({ length: 12 }, () => fixture()));
        const outcomes = await Promise.all(fixtures.map(f => archiveCentreInTransaction(args(f))));
        expect(outcomes.every(o => o.kind === 'archived')).toBe(true);
    });
    it('retains paid invoices byte for byte and counts unpaid work inside archive transaction', async () => {
        const f = await fixture();
        const [parent] = await db.insert(parents).values({ organisationId: f.orgId, firstName: 'Synthetic', lastName: 'Parent', email: 'synthetic@example.invalid', preferredContact: 'email' }).returning();
        const [invoice] = await db.insert(invoices).values({ organisationId: f.orgId, centreId: f.id, parentId: parent.id, invoiceNumber: randomUUID(), amount: '45.00', status: 'paid', invoiceDate: new Date(), dueDate: new Date() }).returning();
        const before = await client`SELECT to_jsonb(i) AS data FROM invoices i WHERE id = ${invoice.id}`;
        await db.insert(invoices).values({ organisationId: f.orgId, centreId: f.id, parentId: parent.id, invoiceNumber: randomUUID(), amount: '25.00', status: 'sent', invoiceDate: new Date(), dueDate: new Date() });
        const pending = await archiveCentreInTransaction({ ...args(f), acknowledgeOpenItems: false });
        expect(pending).toMatchObject({ kind: 'open-items', counts: { unpaidInvoices: 1 } });
        expect((await archiveCentreInTransaction(args(f))).kind).toBe('archived');
        expect(await client`SELECT to_jsonb(i) AS data FROM invoices i WHERE id = ${invoice.id}`).toEqual(before);
        await expect(assertCentreActive(f.id, f.orgId)).rejects.toThrow('archived');
        await assertCentreActive(f.other, f.orgId);
    });
    it('public booking and availability reject archived ids before any service side effects', async () => {
        const f = await fixture();
        await archiveCentreInTransaction(args(f));
        const body = { parent: { firstName: 'Synthetic', lastName: 'Parent', email: 'synthetic@example.invalid' }, children: [{ firstName: 'Synthetic', lastName: 'Child', schoolYear: 'Y1', subjects: ['Maths'] }], appointment: { centreId: f.id, modality: 'in_person', startAt: new Date(Date.now() + 86400000).toISOString(), duration: 60 }, consent: { communications: true } };
        const result = await booking(new NextRequest('http://localhost/api/bookings', { method: 'POST', body: JSON.stringify(body) }));
        expect(result.status).toBe(400);
        expect(mocks.createBooking).not.toHaveBeenCalled();
        const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
        expect((await availability(new NextRequest(`http://localhost/api/availability?centreId=${f.id}&date=${date}`))).status).toBe(404);
        expect(mocks.slots).not.toHaveBeenCalled();
        mocks.slots.mockResolvedValue([]);
        expect((await availability(new NextRequest(`http://localhost/api/availability?centreId=${f.other}&date=${date}`))).status).toBe(200);
    });
    it('restore and its audit commit together; audit failure leaves centre archived', async () => {
        const f = await fixture('ORG_OWNER', 'AuditFailure');
        await archiveCentreInTransaction(args(f));
        expect((await restore(request(f.id, 'restore'), ctx(f.id))).status).toBe(500);
        const current = await db.query.centres.findFirst({ where: eq(centres.id, f.id) });
        expect(current?.archivedAt).not.toBeNull();
        expect(await db.query.auditEvents.findMany({ where: and(eq(auditEvents.organisationId, f.orgId), eq(auditEvents.eventType, 'centre_restored')) })).toHaveLength(0);
        await db.update(centres).set({ name: 'Restore succeeds' }).where(eq(centres.id, f.id));
        expect((await restore(request(f.id, 'restore'), ctx(f.id))).status).toBe(200);
        expect((await db.query.centres.findFirst({ where: eq(centres.id, f.id) }))?.archivedAt).toBeNull();
        expect(await db.query.auditEvents.findMany({ where: eq(auditEvents.organisationId, f.orgId) })).toHaveLength(2);
        expect((await restore(request(f.id, 'restore'), ctx(f.id))).status).toBe(200);
        expect(await db.query.auditEvents.findMany({ where: eq(auditEvents.organisationId, f.orgId) })).toHaveLength(2);
    });
});


describe('archived money and cron boundaries on real PostgreSQL', () => {
    it('rejects money creation, issuance and sending for an archived centre', async () => {
        const f = await fixture();
        const [parent] = await db.insert(parents).values({ organisationId: f.orgId, firstName: 'Synthetic', lastName: 'Parent', preferredContact: 'email', email: 'synthetic@example.invalid' }).returning();
        const [invoice] = await db.insert(invoices).values({ organisationId: f.orgId, centreId: f.id, parentId: parent.id, invoiceNumber: randomUUID(), amount: '45.00', status: 'draft', invoiceDate: new Date(), dueDate: new Date() }).returning();
        await archiveCentreInTransaction(args(f));
        await expect(createInvoice({ parentId: parent.id, childIds: [], centreId: f.id, amount: '45.00', dueDate: new Date(), invoiceDate: new Date() })).rejects.toThrow('Centre not found');
        await expect(issueDraftInvoice(invoice.id)).rejects.toThrow('archived');
        await db.update(invoices).set({ status: 'sent' }).where(eq(invoices.id, invoice.id));
        expect(await resendInvoiceEmail(invoice.id)).toMatchObject({ success: false, error: 'Centre not found or archived' });
        expect(mocks.invoiceSend).not.toHaveBeenCalled();
        // In-transaction authorization also rejects a demotion after a preflight check.
        await db.update(orgMemberships).set({ role: 'MANAGER' }).where(eq(orgMemberships.userId, f.userId));
        await expect(archiveCentreInTransaction(args(f, f.other))).rejects.toThrow();
    });
    it('reminder and billing crons skip archived records while retaining active records', async () => {
        const f = await fixture();
        const [parent] = await db.insert(parents).values({ organisationId: f.orgId, firstName: 'Synthetic', lastName: 'Parent', preferredContact: 'email', email: 'synthetic@example.invalid' }).returning();
        const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(12, 0, 0, 0);
        for (const id of [f.id, f.other]) {
            await db.insert(bookings).values({ centreId: id, parentId: parent.id, startAt: tomorrow, modality: 'in_person', confirmationCode: randomUUID(), magicLinkToken: randomUUID(), communicationsConsent: true });
            await db.insert(billingConfigs).values({ organisationId: f.orgId, centreId: id, parentId: parent.id, billingAnchorDate: new Date().toISOString().slice(0, 10) });
        }
        const unacknowledged = await archiveCentreInTransaction({ ...args(f), acknowledgeOpenItems: false });
        expect(unacknowledged.kind).toBe('open-items');
        await archiveCentreInTransaction(args(f));
        const reminderResponse = await reminders(new NextRequest('http://localhost/api/cron/reminders', { method: 'POST' }));
        expect(reminderResponse.status, JSON.stringify(mocks.errors)).toBe(200);
        expect((await reminderResponse.json()).total).toBe(1);
        expect(mocks.reminderSend).not.toHaveBeenCalled(); // provider disabled; selection is real SQL
        const billingResponse = await billing(new NextRequest('http://localhost/api/cron/billing', { method: 'POST' }));
        expect(billingResponse.status).toBe(200);
        expect((await billingResponse.json()).processed).toBe(1);
        expect(await db.query.invoices.findMany({ where: eq(invoices.organisationId, f.orgId) })).toHaveLength(0);
    });
});
