import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const m = vi.hoisted(() => ({
    session: vi.fn(),
    findFirst: vi.fn(),
    membership: vi.fn(),
    txSelectRows: vi.fn(),
    txUpdateWhere: vi.fn(),
    txInsertValues: vi.fn(),
    counts: [] as number[],
}));

vi.mock('@/lib/session', () => ({ getApiSession: m.session }));
vi.mock('@/db', () => {
    const selectCount = () => ({ from: () => ({ where: () => Promise.resolve([{ n: m.counts.shift() ?? 0 }]) }) });
    const tx = {
        select: (fields: Record<string, unknown>) => ({ from: () => ({ where: () => fields.n ? Promise.resolve([{ n: m.counts.shift() ?? 0 }]) : fields.role ? { for: () => Promise.resolve([{ role: 'ORG_OWNER' }]) } : { orderBy: () => ({ for: () => m.txSelectRows() }) } }) }),
        update: () => ({ set: () => ({ where: m.txUpdateWhere }) }),
        insert: () => ({ values: m.txInsertValues }),
    };
    return {
        db: {
            query: { centres: { findFirst: m.findFirst }, orgMemberships: { findFirst: m.membership } },
            select: selectCount,
            transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
        },
    };
});

import { archiveCentreInTransaction, authoriseCentreArchive } from './centre-archive';

const CID = '11111111-1111-4111-8111-111111111111';
const sess = (role: string, orgId: string | null = 'org-1') => ({ user: { id: 'u1', organisationId: orgId, role } });

describe('authoriseCentreArchive', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        m.membership.mockResolvedValue({ role: 'ORG_OWNER' });
        m.findFirst.mockResolvedValue({ id: CID, name: 'Lewisham', archivedAt: null });
    });

    it('401 when unauthenticated', async () => {
        m.session.mockResolvedValue(null);
        expect(await authoriseCentreArchive(CID)).toMatchObject({ ok: false, status: 401 });
    });

    it.each(['MANAGER', 'TUTOR', 'FRONT_DESK', 'PARENT', undefined])('403 for role %s', async (role) => {
        m.session.mockResolvedValue(sess(role as string));
        expect(await authoriseCentreArchive(CID)).toMatchObject({ ok: false, status: 403 });
        expect(m.findFirst).not.toHaveBeenCalled();
    });

    it('400 for a malformed id', async () => {
        m.session.mockResolvedValue(sess('ORG_OWNER'));
        expect(await authoriseCentreArchive('nope')).toMatchObject({ ok: false, status: 400 });
    });

    it('404 for a centre in another organisation (lookup is org-scoped)', async () => {
        m.session.mockResolvedValue(sess('ORG_OWNER'));
        m.findFirst.mockResolvedValue(undefined);
        expect(await authoriseCentreArchive(CID)).toMatchObject({ ok: false, status: 404 });
        const q = new PgDialect().sqlToQuery(m.findFirst.mock.calls[0][0].where);
        expect(q.params).toEqual([CID, 'org-1']);
    });

    it('ok for the owner of the centre org', async () => {
        m.session.mockResolvedValue(sess('ORG_OWNER'));
        expect(await authoriseCentreArchive(CID)).toMatchObject({ ok: true, organisationId: 'org-1', userId: 'u1' });
    });
});

describe('archiveCentreInTransaction', () => {
    const args = (ack = false) => ({
        organisationId: 'org-1', userId: 'u1', centre: { id: CID, name: 'Lewisham' }, reason: 'Closed', acknowledgeOpenItems: ack,
    });
    const other = { id: 'other', archivedAt: null };
    const self = { id: CID, archivedAt: null };

    beforeEach(() => {
        vi.resetAllMocks();
        m.counts.length = 0;
        m.txUpdateWhere.mockResolvedValue(undefined);
        m.txInsertValues.mockResolvedValue(undefined);
    });

    it('refuses the last active centre and writes nothing', async () => {
        m.txSelectRows.mockResolvedValue([self, { id: 'archived', archivedAt: new Date() }]);
        expect(await archiveCentreInTransaction(args())).toEqual({ kind: 'last-active-centre' });
        expect(m.txUpdateWhere).not.toHaveBeenCalled();
        expect(m.txInsertValues).not.toHaveBeenCalled();
    });

    it('requires acknowledgement when there are unpaid invoices, writing nothing', async () => {
        m.txSelectRows.mockResolvedValue([self, other]);
        m.counts.push(3, 5, 1, 2, 4, 1, 2); // children,bookings,upcoming,registrations,invoices,unpaid,staff
        const out = await archiveCentreInTransaction(args(false));
        expect(out.kind).toBe('open-items');
        expect(m.txUpdateWhere).not.toHaveBeenCalled();
        expect(m.txInsertValues).not.toHaveBeenCalled();
    });

    it('archives with acknowledgement and writes an audit event in the same transaction', async () => {
        m.txSelectRows.mockResolvedValue([self, other]);
        m.counts.push(3, 5, 1, 2, 4, 1, 2);
        const out = await archiveCentreInTransaction(args(true));
        expect(out.kind).toBe('archived');
        expect(m.txUpdateWhere).toHaveBeenCalledTimes(1);
        expect(m.txInsertValues).toHaveBeenCalledWith(
            expect.objectContaining({ organisationId: 'org-1', userId: 'u1', eventType: 'centre_archived' })
        );
        const data = JSON.parse(m.txInsertValues.mock.calls[0][0].eventData);
        expect(data).toMatchObject({ centreId: CID, acknowledgedOpenItems: true });
        expect(data).not.toHaveProperty('reason');
        expect(JSON.stringify(data)).not.toMatch(/email|phone/i); // counts only, no personal data
    });

    it('archives without acknowledgement when nothing is outstanding', async () => {
        m.txSelectRows.mockResolvedValue([self, other]);
        m.counts.push(3, 5, 0, 2, 4, 0, 2);
        expect((await archiveCentreInTransaction(args(false))).kind).toBe('archived');
    });

    it('is idempotent: already archived changes nothing', async () => {
        const at = new Date('2026-12-01T00:00:00Z');
        m.txSelectRows.mockResolvedValue([{ id: CID, archivedAt: at }, other]);
        expect(await archiveCentreInTransaction(args(true))).toEqual({ kind: 'already-archived', archivedAt: at });
        expect(m.txUpdateWhere).not.toHaveBeenCalled();
        expect(m.txInsertValues).not.toHaveBeenCalled();
    });
});
