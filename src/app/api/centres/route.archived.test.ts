import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const m = vi.hoisted(() => ({ session: vi.fn(), where: vi.fn(), accessible: vi.fn() }));
vi.mock('@/lib/session', () => ({ getApiSession: m.session }));
vi.mock('@/lib/permissions', () => ({ getUserAccessibleCentres: m.accessible }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/db', () => ({ db: { select: () => ({ from: () => ({ where: m.where }) }) } }));

import { GET } from './route';

describe('GET /api/centres excludes archived centres', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        m.where.mockResolvedValue([{ id: 'c1', name: 'Active' }]);
    });

    it('401 without a session', async () => {
        m.session.mockResolvedValue(null);
        expect((await GET({} as never)).status).toBe(401);
    });

    it('owner query filters archived_at IS NULL, scoped to the org', async () => {
        m.session.mockResolvedValue({ user: { id: 'u', organisationId: 'org-1', role: 'ORG_OWNER' } });
        const res = await GET({} as never);
        expect(await res.json()).toEqual([{ id: 'c1', name: 'Active' }]);
        const q = new PgDialect().sqlToQuery(m.where.mock.calls[0][0]);
        expect(q.sql).toMatch(/"archived_at" is null/);
        expect(q.params).toEqual(['org-1']);
    });

    it('non-owner list comes from getUserAccessibleCentres (which hides archived centres)', async () => {
        m.session.mockResolvedValue({ user: { id: 'u', organisationId: 'org-1', role: 'MANAGER' } });
        m.accessible.mockResolvedValue([{ id: 'c2', name: 'Other', archivedAt: null }]);
        expect(await (await GET({} as never)).json()).toEqual([{ id: 'c2', name: 'Other' }]);
    });
});
