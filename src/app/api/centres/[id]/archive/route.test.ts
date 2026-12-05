import { describe, it, expect, vi, beforeEach } from 'vitest';

const authorise = vi.fn();
const archiveTx = vi.fn();

vi.mock('@/lib/centre-archive', () => ({
    CentreArchiveForbiddenError: class extends Error {},
    authoriseCentreArchive: (...a: unknown[]) => authorise(...a),
    archiveCentreInTransaction: (...a: unknown[]) => archiveTx(...a),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

import { POST } from './route';

const ctx = { params: Promise.resolve({ id: 'c1' }) };
const req = (body: unknown) =>
    new Request('http://x/api/centres/c1/archive', { method: 'POST', headers: { origin: 'http://x' }, body: JSON.stringify(body) }) as never;
const okAuth = (archivedAt: Date | null = null) => ({
    ok: true, userId: 'u1', organisationId: 'o1', centreId: 'c1', centre: { name: 'Lewisham', archivedAt },
});

describe('POST /api/centres/[id]/archive', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        archiveTx.mockResolvedValue({ kind: 'archived', archivedAt: new Date('2026-12-04T10:00:00Z') });
    });

    it.each([[401, 'Unauthorized'], [403, 'Forbidden'], [404, 'Centre not found'], [400, 'Invalid centre ID']])(
        'passes through the auth failure %i',
        async (status, error) => {
            authorise.mockResolvedValue({ ok: false, status, error });
            expect((await POST(req({ confirmName: 'Lewisham' }), ctx)).status).toBe(status);
            expect(archiveTx).not.toHaveBeenCalled();
        }
    );

    it('rejects a missing body', async () => {
        authorise.mockResolvedValue(okAuth());
        expect((await POST(req({}), ctx)).status).toBe(400);
        expect(archiveTx).not.toHaveBeenCalled();
    });

    it.each(['Nope', 'lewisham', ''])('rejects wrong confirmation "%s" (case-sensitive)', async (typed) => {
        authorise.mockResolvedValue(okAuth());
        const res = await POST(req({ confirmName: typed }), ctx);
        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe('CONFIRMATION_MISMATCH');
        expect(archiveTx).not.toHaveBeenCalled();
    });

    it('accepts the exact name with surrounding whitespace trimmed', async () => {
        authorise.mockResolvedValue(okAuth());
        expect((await POST(req({ confirmName: '  Lewisham ' }), ctx)).status).toBe(200);
    });

    it('returns 409 LAST_ACTIVE_CENTRE', async () => {
        authorise.mockResolvedValue(okAuth());
        archiveTx.mockResolvedValue({ kind: 'last-active-centre' });
        const res = await POST(req({ confirmName: 'Lewisham' }), ctx);
        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe('LAST_ACTIVE_CENTRE');
    });

    it('returns 409 with counts when unpaid invoices / upcoming bookings are not acknowledged', async () => {
        authorise.mockResolvedValue(okAuth());
        archiveTx.mockResolvedValue({ kind: 'open-items', counts: { unpaidInvoices: 2, upcomingBookings: 1 } });
        const res = await POST(req({ confirmName: 'Lewisham' }), ctx);
        const body = await res.json();
        expect(res.status).toBe(409);
        expect(body.code).toBe('OPEN_ITEMS_ACK_REQUIRED');
        expect(body.counts.unpaidInvoices).toBe(2);
        expect(archiveTx).toHaveBeenCalledWith(expect.objectContaining({ acknowledgeOpenItems: false }));
    });

    it('discards free text reason and forwards acknowledgement scoped to the session org', async () => {
        authorise.mockResolvedValue(okAuth());
        const res = await POST(req({ confirmName: 'Lewisham', reason: 'Private text discarded', acknowledgeOpenItems: true }), ctx);
        expect(res.status).toBe(200);
        expect((await res.json()).ok).toBe(true);
        expect(archiveTx).toHaveBeenCalledWith(
            expect.objectContaining({ organisationId: 'o1', userId: 'u1', reason: null, acknowledgeOpenItems: true })
        );
    });

    it('is idempotent when already archived (no transaction run)', async () => {
        authorise.mockResolvedValue(okAuth(new Date('2026-12-01T00:00:00Z')));
        const res = await POST(req({}), ctx);
        expect(res.status).toBe(200);
        expect(archiveTx).not.toHaveBeenCalled();
    });
});
