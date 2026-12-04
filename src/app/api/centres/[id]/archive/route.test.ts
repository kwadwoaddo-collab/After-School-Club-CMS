import { describe, it, expect, vi, beforeEach } from 'vitest';

const authorise = vi.fn();
const countActive = vi.fn();
const insertValues = vi.fn().mockResolvedValue(undefined);
const returning = vi.fn();

vi.mock('@/lib/centre-archive', () => ({
    authoriseCentreArchive: (...a: unknown[]) => authorise(...a),
    countActiveCentres: (...a: unknown[]) => countActive(...a),
    getCentreArchiveCounts: vi.fn().mockResolvedValue({ children: 1 }),
}));
vi.mock('@/db', () => ({
    db: {
        update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
        insert: () => ({ values: insertValues }),
    },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

import { POST } from './route';

const ctx = { params: Promise.resolve({ id: 'c1' }) };
const req = (body: unknown) =>
    new Request('http://x/api/centres/c1/archive', { method: 'POST', body: JSON.stringify(body) }) as never;
const okAuth = (archivedAt: Date | null = null) => ({
    ok: true, userId: 'u1', organisationId: 'o1', centreId: 'c1', centre: { name: 'Lewisham', archivedAt },
});

describe('POST /api/centres/[id]/archive', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        countActive.mockResolvedValue(3);
        returning.mockResolvedValue([{ id: 'c1' }]);
    });

    it('returns the auth failure status (non-owner)', async () => {
        authorise.mockResolvedValue({ ok: false, status: 403, error: 'Forbidden' });
        expect((await POST(req({ confirmName: 'Lewisham' }), ctx)).status).toBe(403);
        expect(insertValues).not.toHaveBeenCalled();
    });

    it('rejects a wrong confirmation name', async () => {
        authorise.mockResolvedValue(okAuth());
        expect((await POST(req({ confirmName: 'Nope' }), ctx)).status).toBe(400);
        expect(returning).not.toHaveBeenCalled();
    });

    it('refuses to archive the last active centre', async () => {
        authorise.mockResolvedValue(okAuth());
        countActive.mockResolvedValue(1);
        expect((await POST(req({ confirmName: 'Lewisham' }), ctx)).status).toBe(409);
        expect(returning).not.toHaveBeenCalled();
    });

    it('archives and writes an audit event', async () => {
        authorise.mockResolvedValue(okAuth());
        const res = await POST(req({ confirmName: 'Lewisham', reason: 'Closed' }), ctx);
        expect(res.status).toBe(200);
        expect((await res.json()).ok).toBe(true);
        expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'centre_archived' }));
    });

    it('is idempotent when already archived', async () => {
        authorise.mockResolvedValue(okAuth(new Date('2026-12-01T00:00:00Z')));
        const res = await POST(req({}), ctx);
        expect(res.status).toBe(200);
        expect(returning).not.toHaveBeenCalled();
    });
});
