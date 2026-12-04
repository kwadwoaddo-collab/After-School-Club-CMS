import { normalizePage } from '@/lib/search-params';
import { requireTenantSession } from '@/lib/session';
import { redirect } from 'next/navigation';
import dynamic from 'next/dynamic';
import { db } from '@/db';
import { centres, invoices } from '@/db/schema';
import { eq, asc, desc, and, count, inArray } from 'drizzle-orm';
import { Download, CreditCard } from 'lucide-react';
import { resolveActiveCentreId } from '@/lib/centre-filter';
import { getUserAccessibleCentres, isOrgOwner } from '@/lib/permissions';
import { isValidUuid } from '@/lib/uuid';
import { Suspense } from 'react';
import Link from 'next/link';
import type { FinanceInvoice } from '@/features/finance/components/FinanceDataGridClient';
import FinanceWorkspace from '@/features/finance/components/FinanceWorkspace';
import { isFinanceWorkspaceView, type WorkspaceInvoice } from '@/features/finance/domain/finance-workspace';
import { toLondonBusinessDate } from '@/features/finance/domain/invoice-collection-state';
import { buildInvoiceCollectionStageSql } from '@/features/finance/domain/invoice-collection-sql';
import FinanceDashboardFilters from '@/features/finance/components/FinanceDashboardFilters';
import { fetchBillingCycles, type BillingCycleRow } from '@/features/billing/queries';
import { logger } from '@/lib/logger';
import { formerStudentOutstandingSql, activeStudentInvoiceSql, draftLifecycleReviewSql } from '@/features/finance/domain/former-balances';
import { fetchOwnerCashReceiptsLedger } from '@/features/finance/cash-receipts-queries';
import type { CashReceiptsLedgerResult } from '@/features/finance/domain/cash-receipts-ledger';

const CashReceiptsOwnerView = dynamic(() => import('@/features/finance/components/CashReceiptsOwnerView'));
const BillingCyclesTab = dynamic(() => import('@/features/billing/components/BillingCyclesTab'));
const FinanceDataGridClient = dynamic(() => import('@/features/finance/components/FinanceDataGridClient'));

type OrgCentre = Awaited<ReturnType<typeof getUserAccessibleCentres>>[number];

function serialize<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj, (_key, value) => typeof value === 'bigint' ? Number(value) : value));
}

export default async function FinancePage(props: {
    searchParams: Promise<{
        centre?: string;
        page?: string;
        status?: string;
        view?: string;
        family?: string;
        task?: string;
        create?: string;
        month?: string;
    }>
}) {
    const searchParams = await props.searchParams;
    const session = await requireTenantSession();

    if (!session?.user) return redirect('/login');
    if (!session.user.organisationId) return redirect('/onboarding');
    
    // Check role access - ORG_OWNER or MANAGER
    const userRole = session.user.role;
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        return redirect('/dashboard');
    }

    const organisationId = session.user.organisationId;
    const userId = session.user.id;

    const [isOwner, centresResult] = await Promise.all([
        userRole === 'ORG_OWNER' ? isOrgOwner(userId) : Promise.resolve(false),
        getUserAccessibleCentres(userId)
            .then((rows) => ({ rows, error: null as unknown }))
            .catch((error: unknown) => ({ rows: [] as OrgCentre[], error })),
    ]);

    if ((searchParams.view === 'cashflow' || searchParams.view === 'outgoings') && !isOwner) {
        return redirect('/dashboard/finance');
    }

    const page = normalizePage(searchParams.page);
    const pageSize = 50;
    const statusFilter = searchParams.status || 'all';
    const formerBalancesView = searchParams.view === 'former';
    const invoiceHistoryView = searchParams.view === 'history';
    const familyView = searchParams.view === 'families';
    const cashflowView = isOwner && searchParams.view === 'cashflow';
    const outgoingsView = isOwner && searchParams.view === 'outgoings';
    const ledgerView = cashflowView || outgoingsView;
    const workspaceView = !ledgerView && isFinanceWorkspaceView(searchParams);

    let orgCentres: OrgCentre[] = [];
    let activeCentreId = 'all';
    let initialHasFetchError = false;

    const todayStr = toLondonBusinessDate();
    const monthStart = `${todayStr.slice(0, 7)}-01`;

    if (centresResult.error) {
        logger.error('[finance] fetchInvoices failed:', centresResult.error);
        initialHasFetchError = true;
    } else {
        orgCentres = serialize(centresResult.rows);
        const centreIdsForResolve = orgCentres.map((c: { id: string }) => c.id);
        try {
            activeCentreId = await resolveActiveCentreId(searchParams.centre, centreIdsForResolve);
        } catch (err) {
            logger.error('[finance] fetchInvoices failed:', err);
            initialHasFetchError = true;
        }
    }

    const validCentreIds = orgCentres.map((c: { id: string }) => c.id);

    const [invoicesOutcome, cyclesOutcome] = await Promise.all([
        (async (): Promise<{
            workspaceInvoices: WorkspaceInvoice[];
            cashReceiptsLedger: CashReceiptsLedgerResult | null;
            totalInvoices: number;
            paginatedInvoices: FinanceInvoice[];
            hasError: boolean;
        }> => {
            if (initialHasFetchError) {
                return {
                    workspaceInvoices: [],
                    cashReceiptsLedger: null,
                    totalInvoices: 0,
                    paginatedInvoices: [],
                    hasError: true,
                };
            }

            const centreFilter = activeCentreId !== 'all'
                ? eq(invoices.centreId, activeCentreId)
                : isOwner
                    ? undefined
                    : validCentreIds.length > 0
                        ? inArray(invoices.centreId, validCentreIds)
                        : inArray(invoices.centreId, []);

            let dbStatusFilter = undefined;
            if (statusFilter === 'paid') {
                dbStatusFilter = eq(invoices.status, 'paid');
            } else if (statusFilter === 'draft') {
                dbStatusFilter = eq(invoices.status, 'draft');
            } else if (statusFilter === 'sent') {
                dbStatusFilter = eq(invoices.status, 'sent');
            } else if (statusFilter === 'partially_paid') {
                dbStatusFilter = eq(invoices.status, 'partially_paid');
            } else if (statusFilter === 'upcoming') {
                dbStatusFilter = buildInvoiceCollectionStageSql('upcoming', todayStr);
            } else if (statusFilter === 'in_period') {
                dbStatusFilter = buildInvoiceCollectionStageSql('in_period', todayStr);
            } else if (statusFilter === 'overdue') {
                dbStatusFilter = buildInvoiceCollectionStageSql('overdue', todayStr);
            }

            const combinedFilter = and(
                eq(invoices.organisationId, organisationId),
                centreFilter,
                dbStatusFilter,
                formerBalancesView ? formerStudentOutstandingSql() : invoiceHistoryView ? undefined : activeStudentInvoiceSql(),
            );

            if (ledgerView) {
                const ledgerCentres = db.query?.centres?.findMany
                    ? await db.query.centres.findMany({
                          where: eq(centres.organisationId, organisationId),
                          columns: { id: true, name: true, archivedAt: true },
                          orderBy: (c, { asc: ascFn }) => [ascFn(c.name)],
                      })
                    : orgCentres;
                const ledger = await fetchOwnerCashReceiptsLedger({
                    userId,
                    organisationId,
                    centres: (ledgerCentres ?? orgCentres).map((c: { id: string; name: string; archivedAt?: Date | string | null }) => ({
                        id: c.id,
                        name: c.archivedAt ? `${c.name} (Archived)` : c.name,
                    })),
                    activeCentreId,
                    selectedMonth: searchParams.month,
                });
                return {
                    workspaceInvoices: [],
                    cashReceiptsLedger: ledger,
                    totalInvoices: 0,
                    paginatedInvoices: [],
                    hasError: false,
                };
            }

            if (workspaceView) {
                // Read-only action projection: lifecycle-independent so paused/stopped and legacy debts remain visible.
                // Fetch a thin full-centre set before deriving counts; pagination never changes queue totals.
                const wsRows = await db.query.invoices.findMany({
                    where: and(eq(invoices.organisationId, organisationId), centreFilter),
                    columns: { id:true, invoiceNumber:true, organisationId:true, centreId:true, parentId:true, childId:true, billingConfigId:true, amount:true, status:true, serviceType:true, invoiceDate:true, dueDate:true, billingPeriodStart:true, billingPeriodEnd:true, createdAt:true, coveredChildrenJson:true },
                    extras: { needsBillingReview: draftLifecycleReviewSql().as('needs_billing_review') },
                    with: {
                        centre: { columns: { id:true, name:true, archivedAt:true } },
                        child: { columns: { id:true, firstName:true, lastName:true } },
                        parent: { columns: { id:true, firstName:true, lastName:true, phone:true, deletedAt:true } },
                        payments: { columns: { id:true, amount:true, status:true, reversedAt:true, recordedAt:true } },
                    },
                });
                return {
                    workspaceInvoices: wsRows,
                    cashReceiptsLedger: null,
                    totalInvoices: 0,
                    paginatedInvoices: [],
                    hasError: false,
                };
            }

            if (!familyView) {
                const invoiceOrderBy =
                    statusFilter === 'overdue' || statusFilter === 'in_period'
                        ? [asc(invoices.dueDate), desc(invoices.createdAt)]
                        : [desc(invoices.createdAt)];

                const [[countResult], rows] = await Promise.all([
                    db.select({ count: count() }).from(invoices).where(combinedFilter),
                    db.query.invoices.findMany({
                        where: combinedFilter,
                        extras: { needsBillingReview: draftLifecycleReviewSql().as('needs_billing_review') },
                        limit: pageSize,
                        offset: (page - 1) * pageSize,
                        orderBy: invoiceOrderBy,
                        with: {
                            centre: true,
                            child: true,
                            parent: true,
                            payments: true,
                            lineItems: true
                        }
                    }),
                ]);
                return {
                    workspaceInvoices: [],
                    cashReceiptsLedger: null,
                    totalInvoices: Number(countResult?.count || 0),
                    paginatedInvoices: rows,
                    hasError: false,
                };
            }

            return {
                workspaceInvoices: [],
                cashReceiptsLedger: null,
                totalInvoices: 0,
                paginatedInvoices: [],
                hasError: false,
            };
        })().catch((err) => {
            logger.error('[finance] fetchInvoices failed:', err);
            return {
                workspaceInvoices: [] as WorkspaceInvoice[],
                cashReceiptsLedger: null as CashReceiptsLedgerResult | null,
                totalInvoices: 0,
                paginatedInvoices: [] as FinanceInvoice[],
                hasError: true,
            };
        }),
        (async (): Promise<{ cycles: BillingCycleRow[]; hasError: boolean }> => {
            if (!workspaceView && !familyView) {
                return { cycles: [], hasError: false };
            }
            const fetchedCycles = await fetchBillingCycles(organisationId, activeCentreId);
            return {
                cycles: fetchedCycles.filter((c) => validCentreIds.includes(c.config.centreId)),
                hasError: false,
            };
        })().catch((err) => {
            logger.error('[finance] fetchBillingCycles failed:', err);
            return { cycles: [] as BillingCycleRow[], hasError: true };
        }),
    ]);

    const { workspaceInvoices, cashReceiptsLedger, totalInvoices, paginatedInvoices } = invoicesOutcome;
    const hasFetchError = invoicesOutcome.hasError;
    const billingCycles = cyclesOutcome.cycles;
    const cycleFetchError = cyclesOutcome.hasError;

    const serializedInvoices = serialize(paginatedInvoices);
    const serializedBillingCycles = serialize(billingCycles);

    const activeCentreParam: Record<string, string> = activeCentreId !== 'all' ? { centre: activeCentreId } : {};

    return (
        <div className="max-w-7xl mx-auto space-y-6">
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-page-title text-text">
                        {outgoingsView
                            ? 'Outgoings & expenses'
                            : cashflowView
                              ? 'Cashflow & outgoings'
                              : formerBalancesView
                                ? 'Former / Paused Students Outstanding Balances'
                                : invoiceHistoryView
                                  ? 'All Invoice History'
                                  : familyView
                                    ? 'Family accounts'
                                    : 'Finance'}
                    </h1>
                    <p className="text-muted-foreground mt-1 text-sm">
                        {outgoingsView
                            ? 'Record club outgoings and expenses across centres, and review weekly and yearly totals.'
                            : cashflowView
                              ? 'Verified Monday–Sunday money in, club outgoings, net cashflow, and Month-on-Month / Year-on-Year comparisons.'
                              : formerBalancesView
                                ? 'Follow up issued unpaid invoices without reactivating student billing.'
                                : 'Review invoices and record money received.'}
                    </p>
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                    <nav aria-label="Finance views" className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-surface-alt border border-border text-xs">
                        {!workspaceView && (
                            <Link
                                href={`/dashboard/finance?${new URLSearchParams({ ...activeCentreParam })}`}
                                className="inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg font-semibold text-muted-foreground hover:text-foreground transition-colors"
                            >
                                Daily tasks
                            </Link>
                        )}
                        {isOwner && (
                            <>
                                <Link
                                    href={`/dashboard/finance?${new URLSearchParams({ ...activeCentreParam, view: 'cashflow' })}`}
                                    aria-current={cashflowView ? 'page' : undefined}
                                    className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                                        cashflowView ? 'bg-surface text-foreground shadow-xs border border-border/80' : 'text-muted-foreground hover:text-foreground'
                                    }`}
                                >
                                    Cashflow & outgoings
                                </Link>
                                <Link
                                    href={`/dashboard/finance?${new URLSearchParams({ ...activeCentreParam, view: 'outgoings' })}#quick-add-outgoing-heading`}
                                    aria-current={outgoingsView ? 'page' : undefined}
                                    className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                                        outgoingsView ? 'bg-surface text-foreground shadow-xs border border-border/80' : 'text-muted-foreground hover:text-foreground'
                                    }`}
                                >
                                    Outgoings
                                </Link>
                            </>
                        )}
                        {[['history', 'All invoices'], ['families', 'Family accounts']].map(([view,label]) => (
                            <Link
                                key={view}
                                href={`/dashboard/finance?${new URLSearchParams({ ...activeCentreParam, view })}`}
                                aria-current={searchParams.view === view ? 'page' : undefined}
                                className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                                    searchParams.view === view ? 'bg-surface text-foreground shadow-xs border border-border/80' : 'text-muted-foreground hover:text-foreground'
                                }`}
                            >
                                {label}
                            </Link>
                        ))}
                        <Link
                            href={isValidUuid(activeCentreId) ? `/dashboard/finance/receipt?${new URLSearchParams(activeCentreParam)}` : '/dashboard/finance/receipt'}
                            className="inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg font-semibold text-muted-foreground hover:text-foreground transition-colors"
                        >
                            Parent receipts
                        </Link>
                        <details className="relative">
                            <summary className="flex min-h-9 cursor-pointer items-center px-2.5 py-1.5 rounded-lg font-semibold text-muted-foreground hover:text-foreground">More</summary>
                            <div className="absolute right-0 top-10 z-20 w-64 rounded-xl border border-border bg-card p-3 shadow-lg">
                                <Link href={`/dashboard/finance?${new URLSearchParams({ ...activeCentreParam, view:'former' })}`} className="block py-1.5 text-xs font-medium text-foreground hover:text-accent transition-colors">Paused / stopped balances</Link>
                            </div>
                        </details>
                    </nav>
                    <Suspense fallback={<div className="w-[180px] h-[44px] bg-secondary/60 rounded-2xl animate-pulse" />}>
                        <FinanceDashboardFilters centres={orgCentres} />
                    </Suspense>
                    {!workspaceView && <a
                        href={`/api/export/finance?${new URLSearchParams({ from: monthStart, to: todayStr, ...activeCentreParam })}`}
                        download={`finance-${monthStart}-to-${todayStr}.csv`}
                        className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-500/20 shadow-sm transition-all active:scale-95 duration-150"
                        title="Download finance CSV for current month"
                    >
                        <Download className="w-4 h-4" aria-hidden="true" />
                        Export CSV
                    </a>}
                </div>
            </div>

            {hasFetchError && (
                <div className="bg-destructive/10 border border-destructive/20 text-destructive px-6 py-4 rounded-2xl flex items-center gap-3 animate-in fade-in">
                    <div className="w-2 h-2 rounded-full bg-destructive animate-pulse" />
                    <p className="text-sm font-semibold">Unable to load finance data — please refresh</p>
                </div>
            )}

            {formerBalancesView && <p className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
                These are existing issued balances, including shared family invoices where a covered student has paused or stopped. Payments and receipts remain available. Pausing a student does not void a debt, create a credit or issue another invoice.
            </p>}
            {ledgerView && cashReceiptsLedger && (
                <CashReceiptsOwnerView
                    ledger={cashReceiptsLedger}
                    activeView={outgoingsView ? 'outgoings' : 'cashflow'}
                />
            )}
            {workspaceView && <FinanceWorkspace key={activeCentreId} invoices={serialize(workspaceInvoices)} cycles={serializedBillingCycles} today={todayStr} invoiceError={hasFetchError} cycleError={cycleFetchError}/>}

            {/* Main Finance Data Grid & KPI Summary */}
            {!workspaceView && !familyView && !ledgerView && <Suspense fallback={<div className="h-[400px] bg-secondary/20 rounded-xl animate-pulse border border-border/60" />}>
                <FinanceDataGridClient 
                    invoices={serializedInvoices}
                    totalCount={totalInvoices}
                    page={page}
                    pageSize={pageSize}
                    statusFilter={statusFilter}
                    centres={orgCentres}
                />
            </Suspense>}

            {/* Billing Cycles Section */}
            {familyView && <div id="family-billing-overview" className="scroll-mt-24 bg-surface border border-border shadow-xs rounded-xl p-6 sm:p-8 animate-in slide-in-from-bottom-4 duration-500 delay-150">
                <div className="flex items-center justify-between mb-6">
                    <h2 className="text-xl font-bold text-foreground flex items-center gap-2.5 tracking-tight">
                        <CreditCard className="w-5 h-5 text-accent" aria-hidden="true" />
                        Family accounts
                    </h2>
                </div>
                <Link className="mb-4 inline-block text-sm text-accent underline" href={`/dashboard/finance?${new URLSearchParams({ ...activeCentreParam })}`}>Back to daily tasks</Link>
                {cycleFetchError ? <p role="alert" className="text-sm text-destructive">Couldn’t load billing schedules. Refresh to try again.</p> : <BillingCyclesTab
                    cycles={searchParams.family ? serializedBillingCycles.filter(cycle => cycle.config.parentId === searchParams.family) : serializedBillingCycles}
                    centreId={activeCentreId}
                />}
            </div>}
        </div>
    );
}
