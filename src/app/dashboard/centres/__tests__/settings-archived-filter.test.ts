import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

const selectLimitMock = vi.fn();
const executeMock = vi.fn();
const findManyMock = vi.fn();
const getUserAccessibleCentresMock = vi.fn();

vi.mock('@/lib/require-auth', () => ({
    requireAuth: vi.fn().mockResolvedValue({
        session: {
            user: {
                id: 'owner-1',
                organisationId: 'org-1',
                role: 'ORG_OWNER',
            },
        },
    }),
}));

vi.mock('@/lib/permissions', () => ({
    getUserAccessibleCentres: (...args: unknown[]) => getUserAccessibleCentresMock(...args),
}));

vi.mock('@/lib/base-url', () => ({
    getTrustedApplicationUrl: () => 'https://app.sprintscaleit.co.uk',
}));

vi.mock('@/features/settings/components/SettingsTabs', () => ({
    default: () => null,
}));

vi.mock('@/db', () => ({
    db: {
        select: () => ({
            from: () => ({
                where: () => ({
                    limit: selectLimitMock,
                }),
            }),
        }),
        execute: (...args: unknown[]) => executeMock(...args),
        query: {
            centres: {
                findMany: (...args: unknown[]) => findManyMock(...args),
            },
        },
    },
}));

describe('SettingsPage archived centres filter (F8)', () => {
    beforeEach(() => {
        selectLimitMock.mockReset().mockResolvedValue([{ id: 'org-1', name: 'Org 1' }]);
        executeMock.mockReset().mockResolvedValue([{ discount_rules: [] }]);
        findManyMock.mockReset().mockResolvedValue([]);
        getUserAccessibleCentresMock.mockReset().mockResolvedValue([]);
    });

    it('filters out archived centres for ORG_OWNER via isNull(centres.archivedAt)', async () => {
        const { default: SettingsPage } = await import('@/app/dashboard/settings/page');
        await SettingsPage();

        expect(findManyMock).toHaveBeenCalledTimes(1);
        const queryArg = findManyMock.mock.calls[0][0] as { where: unknown };
        const dialect = new PgDialect();
        const compiled = dialect.sqlToQuery(queryArg.where as never);
        expect(compiled.sql).toContain('"centres"."organisation_id" = $1');
        expect(compiled.sql).toContain('"centres"."archived_at" is null');
        expect(compiled.params).toEqual(['org-1']);
        expect(getUserAccessibleCentresMock).not.toHaveBeenCalled();
    });
});
