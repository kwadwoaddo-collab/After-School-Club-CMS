// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PgDialect } from 'drizzle-orm/pg-core';

vi.stubGlobal('React', React);

const mocks = vi.hoisted(() => ({
    requireTenantSession: vi.fn(),
    isOrgOwner: vi.fn(),
    getUserAccessibleCentres: vi.fn(),
    resolveActiveCentreId: vi.fn(),
    findManyInvoices: vi.fn(),
    findManyCentres: vi.fn(),
    selectCount: vi.fn(),
    fetchBillingCycles: vi.fn(),
    fetchOwnerCashReceiptsLedger: vi.fn(),
}));

vi.mock('@/lib/session', () => ({
    requireTenantSession: (...args: unknown[]) => mocks.requireTenantSession(...args),
}));

vi.mock('next/navigation', () => ({
    redirect: vi.fn((url: string) => {
        throw new Error(`REDIRECT:${url}`);
    }),
}));

vi.mock('next/link', () => ({
    default: ({ children, ...props }: React.PropsWithChildren<React.AnchorHTMLAttributes<HTMLAnchorElement>>) => (
        <a {...props}>{children}</a>
    ),
}));

vi.mock('@/lib/permissions', () => ({
    isOrgOwner: (...args: unknown[]) => mocks.isOrgOwner(...args),
    getUserAccessibleCentres: (...args: unknown[]) => mocks.getUserAccessibleCentres(...args),
}));

vi.mock('@/lib/centre-filter', () => ({
    resolveActiveCentreId: (...args: unknown[]) => mocks.resolveActiveCentreId(...args),
}));

vi.mock('@/db', () => ({
    db: {
        query: {
            invoices: {
                findMany: (...args: unknown[]) => mocks.findManyInvoices(...args),
            },
            centres: {
                findMany: (...args: unknown[]) => mocks.findManyCentres(...args),
            },
        },
        select: () => ({
            from: () => ({
                where: (...args: unknown[]) => mocks.selectCount(...args),
            }),
        }),
    },
}));

vi.mock('@/features/billing/queries', () => ({
    fetchBillingCycles: (...args: unknown[]) => mocks.fetchBillingCycles(...args),
}));

vi.mock('@/features/finance/cash-receipts-queries', () => ({
    fetchOwnerCashReceiptsLedger: (...args: unknown[]) => mocks.fetchOwnerCashReceiptsLedger(...args),
}));

vi.mock('@/features/finance/components/FinanceDashboardFilters', () => ({
    default: ({ centres }: { centres: { id: string }[] }) => (
        <div data-testid="finance-filters" data-centres={centres.map((c) => c.id).join(',')} />
    ),
}));

vi.mock('@/features/finance/components/FinanceWorkspace', () => ({
    default: ({ cycles }: { cycles: { config: { centreId: string } }[] }) => (
        <div data-testid="finance-workspace" data-cycle-centres={cycles.map((c) => c.config.centreId).join(',')} />
    ),
}));

vi.mock('@/features/finance/components/CashReceiptsOwnerView', () => ({
    default: () => <div data-testid="cash-receipts-owner-view" />,
}));

vi.mock('@/features/billing/components/BillingCyclesTab', () => ({
    default: () => <div data-testid="billing-cycles-tab" />,
}));

vi.mock('@/features/finance/components/FinanceDataGridClient', () => ({
    default: ({ centres }: { centres: { id: string }[] }) => (
        <div data-testid="finance-data-grid" data-centres={centres.map((c) => c.id).join(',')} />
    ),
}));

vi.mock('@/lib/logger', () => ({
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import FinancePage from '../page';

describe('FinancePage owner historical archived-centre reads', () => {
    const dialect = new PgDialect();

    afterEach(() => {
        cleanup();
        vi.resetAllMocks();
    });

    it('includes archived centres in workspaceView (Daily tasks) for ORG_OWNER while keeping switcher & cycles active-only', async () => {
        mocks.requireTenantSession.mockResolvedValue({
            user: { id: 'owner-1', organisationId: 'org-1', role: 'ORG_OWNER' },
        });
        mocks.isOrgOwner.mockResolvedValue(true);
        mocks.getUserAccessibleCentres.mockResolvedValue([{ id: 'c-active', name: 'Sydenham' }]);
        mocks.resolveActiveCentreId.mockResolvedValue('all');
        mocks.findManyInvoices.mockResolvedValue([]);
        mocks.fetchBillingCycles.mockResolvedValue([
            { config: { id: 'cfg-active', centreId: 'c-active' } },
            { config: { id: 'cfg-archived', centreId: 'c-archived' } },
        ]);

        const jsx = await FinancePage({ searchParams: Promise.resolve({ centre: 'all' }) });
        render(jsx);

        // Centre switcher stays active-only
        expect(screen.getByTestId('finance-filters').getAttribute('data-centres')).toBe('c-active');
        // Billing cycles stay active-only
        expect(screen.getByTestId('finance-workspace').getAttribute('data-cycle-centres')).toBe('c-active');

        // Invoice query in workspaceView is scoped only by organisationId (no inArray(activeCentreIds)) and selects archivedAt
        expect(mocks.findManyInvoices).toHaveBeenCalledTimes(1);
        const queryArg = mocks.findManyInvoices.mock.calls[0][0];
        const compiled = dialect.sqlToQuery(queryArg.where);
        expect(compiled.sql).not.toContain('"invoices"."centre_id" in');
        expect(compiled.params).toEqual(['org-1']);
        expect(queryArg.with.centre.columns).toMatchObject({ id: true, name: true, archivedAt: true });
    });

    it.each(['history', 'former'])('includes archived centres in ?view=%s for ORG_OWNER in all-centres view', async (view) => {
        mocks.requireTenantSession.mockResolvedValue({
            user: { id: 'owner-1', organisationId: 'org-1', role: 'ORG_OWNER' },
        });
        mocks.isOrgOwner.mockResolvedValue(true);
        mocks.getUserAccessibleCentres.mockResolvedValue([{ id: 'c-active', name: 'Sydenham' }]);
        mocks.resolveActiveCentreId.mockResolvedValue('all');
        mocks.selectCount.mockResolvedValue([{ count: 1 }]);
        mocks.findManyInvoices.mockResolvedValue([]);

        const jsx = await FinancePage({ searchParams: Promise.resolve({ centre: 'all', view }) });
        render(jsx);

        const dataGrid = await screen.findByTestId('finance-data-grid');
        expect(dataGrid.getAttribute('data-centres')).toBe('c-active');
        expect(mocks.findManyInvoices).toHaveBeenCalledTimes(1);
        const compiled = dialect.sqlToQuery(mocks.findManyInvoices.mock.calls[0][0].where);
        expect(compiled.sql).not.toContain('"invoices"."centre_id" in');
        expect(compiled.params[0]).toBe('org-1');
    });

    it('passes active and archived org centres to fetchOwnerCashReceiptsLedger on ?view=cashflow', async () => {
        mocks.requireTenantSession.mockResolvedValue({
            user: { id: 'owner-1', organisationId: 'org-1', role: 'ORG_OWNER' },
        });
        mocks.isOrgOwner.mockResolvedValue(true);
        mocks.getUserAccessibleCentres.mockResolvedValue([{ id: 'c-active', name: 'Sydenham' }]);
        mocks.resolveActiveCentreId.mockResolvedValue('all');
        mocks.findManyCentres.mockResolvedValue([
            { id: 'c-active', name: 'Sydenham', archivedAt: null },
            { id: 'c-archived', name: 'Dagenham', archivedAt: new Date('2026-11-01T00:00:00Z') },
        ]);
        mocks.fetchOwnerCashReceiptsLedger.mockResolvedValue({
            selectedMonth: '2026-12',
            centres: [],
            weeks: [],
            monthlyTrend: [],
            yearlyRunningLedger: { months: [], byCentre: [], availableYears: [] },
        });

        const jsx = await FinancePage({ searchParams: Promise.resolve({ centre: 'all', view: 'cashflow' }) });
        render(jsx);

        expect(mocks.findManyCentres).toHaveBeenCalledTimes(1);
        expect(mocks.fetchOwnerCashReceiptsLedger).toHaveBeenCalledWith(
            expect.objectContaining({
                organisationId: 'org-1',
                activeCentreId: 'all',
                centres: [
                    { id: 'c-active', name: 'Sydenham' },
                    { id: 'c-archived', name: 'Dagenham (Archived)' },
                ],
            })
        );
    });

    it('still restricts MANAGER to accessible active centres in all-centres view', async () => {
        mocks.requireTenantSession.mockResolvedValue({
            user: { id: 'mgr-1', organisationId: 'org-1', role: 'MANAGER' },
        });
        mocks.getUserAccessibleCentres.mockResolvedValue([{ id: 'c-active', name: 'Sydenham' }]);
        mocks.resolveActiveCentreId.mockResolvedValue('all');
        mocks.findManyInvoices.mockResolvedValue([]);
        mocks.fetchBillingCycles.mockResolvedValue([]);

        await FinancePage({ searchParams: Promise.resolve({ centre: 'all' }) });

        const compiled = dialect.sqlToQuery(mocks.findManyInvoices.mock.calls[0][0].where);
        expect(compiled.sql).toContain('"invoices"."centre_id" in');
        expect(compiled.params).toEqual(['org-1', 'c-active']);
    });
});
