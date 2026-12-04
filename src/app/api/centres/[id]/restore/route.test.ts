import { describe, it, expect, vi, beforeEach } from 'vitest';

const authorise = vi.fn();
const insertValues = vi.fn().mockResolvedValue(undefined);
const returning = vi.fn();

vi.mock('@/lib/centre-archive', () => ({ CentreArchiveForbiddenError: class extends Error {}, assertLiveArchiveOwner: vi.fn(), authoriseCentreArchive: (...a: unknown[]) => authorise(...a) }));
vi.mock('@/db', () => ({
    db: {
        transaction: async (fn: (tx: unknown) => unknown) => fn({ update: () => ({ set: () => ({ where: () => ({ returning }) }) }), insert: () => ({ values: insertValues }) }),
        update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
        insert: () => ({ values: insertValues }),
    },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

import { POST } from './route';

const ctx = { params: Promise.resolve({ id: 'c1' }) };
const req = () => new Request('http://x/api/centres/c1/restore', { method: 'POST', headers: { origin: 'http://x' } }) as never;
const okAuth = (archivedAt: Date | null) => ({
    ok: true, userId: 'u1', organisationId: 'o1', centreId: 'c1', centre: { name: 'Lewisham', archivedAt },
});

describe('POST /api/centres/[id]/restore', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        returning.mockResolvedValue([{ id: 'c1' }]);
    });

    it.each([401, 403, 404])('passes through auth failure %i', async (status) => {
        authorise.mockResolvedValue({ ok: false, status, error: 'x' });
        expect((await POST(req(), ctx)).status).toBe(status);
        expect(returning).not.toHaveBeenCalled();
    });

    it('restores an archived centre and writes an audit event', async () => {
        authorise.mockResolvedValue(okAuth(new Date()));
        expect((await POST(req(), ctx)).status).toBe(200);
        expect(returning).toHaveBeenCalledTimes(1);
        expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'centre_restored', organisationId: 'o1' }));
    });

    it('is idempotent for an already-active centre', async () => {
        authorise.mockResolvedValue(okAuth(null));
        returning.mockResolvedValue([]);
        expect((await POST(req(), ctx)).status).toBe(200);
        expect(returning).toHaveBeenCalled();
        expect(insertValues).not.toHaveBeenCalled();
    });
});
