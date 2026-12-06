import { auditEvents } from '@/db/schema';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/session', () => ({
    requireTenantSession: vi.fn(),
}));

const getUserAccessibleCentreIds = vi.fn();
vi.mock('@/lib/permissions', () => ({
    getUserAccessibleCentreIds: (...args: unknown[]) => getUserAccessibleCentreIds(...args),
}));

vi.mock('next/cache', () => ({
    revalidatePath: vi.fn(),
}));

vi.mock('@/lib/services/email', () => ({
    emailService: {
        sendInvoiceCreated: vi.fn().mockResolvedValue({ success: true }),
    },
}));

vi.mock('@/lib/db-notifications', () => ({
    notifyOwners: vi.fn().mockResolvedValue(undefined),
}));

const mockDbQuery = {
    invoices: { findFirst: vi.fn() },
    children: { findMany: vi.fn() },
    parents: { findFirst: vi.fn() },
    centres: { findFirst: vi.fn() },
    billingConfigs: { findFirst: vi.fn() },
};

const mockTxSelect = vi.fn();
const mockTxUpdate = vi.fn();
const mockTxInsert = vi.fn();
const mockTxDelete = vi.fn();

function makeTxSelectChain(returnValue: any = []) {
    const chain: any = {
        from: vi.fn(() => chain),
        where: vi.fn(() => chain),
        for: vi.fn().mockResolvedValue(returnValue),
        limit: vi.fn().mockResolvedValue(returnValue),
    };
    // Also support when .for is not chained
    chain.then = (resolve: any) => resolve(returnValue);
    return chain;
}

function makeTxDeleteChain() {
    const chain: any = {
        where: vi.fn(() => chain),
    };
    chain.then = (resolve: any) => resolve(undefined);
    return chain;
}

function makeTxUpdateChain(returnValue: any = [{ id: 'mock-id' }]) {
    const chain: any = {
        set: vi.fn(() => chain),
        where: vi.fn(() => chain),
        returning: vi.fn().mockResolvedValue(returnValue),
    };
    chain.then = (resolve: any) => resolve(returnValue);
    return chain;
}

function makeTxInsertChain() {
    const chain: any = {
        values: vi.fn(() => chain),
        returning: vi.fn().mockResolvedValue([{ id: 'mock-id' }]),
    };
    chain.then = (resolve: any) => resolve([{ id: 'mock-id' }]);
    return chain;
}

vi.mock('@/db', () => ({
    db: {
        query: mockDbQuery,
        insert: (...args: any[]) => (mockTxInsert as any)(...args),
        transaction: async (cb: any) => cb({
            select: (...args: any[]) => (mockTxSelect as any)(...args),
            update: (...args: any[]) => (mockTxUpdate as any)(...args),
            insert: (...args: any[]) => (mockTxInsert as any)(...args),
            delete: (...args: any[]) => (mockTxDelete as any)(...args),
            query: mockDbQuery,
            execute: vi.fn().mockResolvedValue(undefined),
        }),
    },
}));

const OWNER_SESSION = { user: { id: 'user-owner', organisationId: 'org-1', role: 'ORG_OWNER' } };
const MANAGER_SESSION = { user: { id: 'user-mgr', organisationId: 'org-1', role: 'MANAGER' } };
const FRONT_DESK_SESSION = { user: { id: 'user-fd', organisationId: 'org-1', role: 'FRONT_DESK' } };

describe('Draft Invoice Lifecycle Actions (§18, B1, B2, B3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockTxSelect.mockImplementation(() => makeTxSelectChain([{ count: 0 }]));
        mockTxUpdate.mockImplementation(() => makeTxUpdateChain());
        mockTxInsert.mockImplementation(() => makeTxInsertChain());
        mockTxDelete.mockImplementation(() => makeTxDeleteChain());
        mockDbQuery.parents.findFirst.mockResolvedValue({ firstName: 'Sample', email: 'dummy@example.test' });
        mockDbQuery.centres.findFirst.mockResolvedValue({ name: 'Dummy centre' });
        mockDbQuery.billingConfigs.findFirst.mockResolvedValue(null);
    });

    describe('issueDraftInvoice (B1)', () => {
        it('returns idempotent success if invoice is already sent', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-1',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'sent',
                amount: '150.00',
                dueDate: new Date('2026-10-15'),
            }]));

            const { issueDraftInvoice } = await import('../actions');
            const res = await issueDraftInvoice('inv-1');
            expect(res.success).toBe(true);
            expect(res.alreadyIssued).toBe(true);
        });

        it('issues without emailing or notifying the parent, including on replay', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            const { emailService } = await import('@/lib/services/email');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);
            const row = { id: 'inv-1', parentId: 'parent', organisationId: 'org-1', centreId: 'centre-1', status: 'draft', amount: '150.00', dueDate: new Date('2026-10-15'), invoiceNumber: 'INV-100' };
            mockTxSelect.mockReturnValue(makeTxSelectChain([row]));
            mockTxUpdate.mockReturnValue(makeTxUpdateChain([{ ...row, status: 'sent' }]));
            const { issueDraftInvoice } = await import('../actions');
            const result = await issueDraftInvoice('inv-1');
            expect(result).toMatchObject({ success: true, alreadyIssued: false, emailStatus: { status: 'not_requested' } });
            expect(emailService.sendInvoiceCreated).not.toHaveBeenCalled();
            expect(mockDbQuery.parents.findFirst).not.toHaveBeenCalled();
            expect(mockTxInsert.mock.calls.every(call => call[0] === auditEvents)).toBe(true);
            mockTxSelect.mockReturnValue(makeTxSelectChain([{ ...row, status: 'sent' }]));
            expect(await issueDraftInvoice('inv-1')).toMatchObject({ success: true, alreadyIssued: true });
            expect(emailService.sendInvoiceCreated).not.toHaveBeenCalled();
        });

        it('rejects if invoice is void', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-1',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'void',
                amount: '150.00',
                dueDate: new Date('2026-10-15'),
            }]));

            const { issueDraftInvoice } = await import('../actions');
            await expect(issueDraftInvoice('inv-1'))
                .rejects.toThrow(/Cannot issue invoice: Status is void/);
        });

        it('rejects if draft invoice amount is <= 0', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-1',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'draft',
                amount: '0.00',
                dueDate: new Date('2026-10-15'),
            }]));

            const { issueDraftInvoice } = await import('../actions');
            await expect(issueDraftInvoice('inv-1'))
                .rejects.toThrow(/Invoice cannot be issued without a valid amount greater than zero/);
        });

        it('keeps an unconfirmed family draft intact and refuses issuance', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);
            mockTxSelect.mockReturnValueOnce(makeTxSelectChain([{
                id: 'inv-prospect', parentId: 'prospect-parent', organisationId: 'org-1', centreId: 'centre-1',
                status: 'draft', amount: '150.00', dueDate: new Date('2026-10-15'),
            }])).mockReturnValueOnce(makeTxSelectChain([]));
            const { issueDraftInvoice } = await import('../actions');
            await expect(issueDraftInvoice('inv-prospect')).rejects.toThrow(/Confirm student enrolment/);
            expect(mockTxUpdate).not.toHaveBeenCalled();
            expect(mockTxInsert).not.toHaveBeenCalled();
        });

        it('successfully transitions draft to sent and audits', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-1',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'draft',
                amount: '150.00',
                dueDate: new Date('2026-10-15'),
                invoiceNumber: 'INV-100',
            }]));
            mockTxUpdate.mockReturnValue(makeTxUpdateChain([{
                id: 'inv-1',
                status: 'sent',
            }]));

            const { issueDraftInvoice } = await import('../actions');
            const res = await issueDraftInvoice('inv-1');

            expect(res.success).toBe(true);
            expect(mockTxUpdate).toHaveBeenCalled();
            expect(mockTxInsert).toHaveBeenCalled();
        });
    });

    describe('updateDraftInvoice (B2)', () => {
        it('strictly blocks updating non-draft invoices', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-1',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'sent',
            }]));

            const { updateDraftInvoice } = await import('../actions');
            await expect(updateDraftInvoice('inv-1', { amount: '200.00' }))
                .rejects.toThrow(/Invoice cannot be edited after issuance/);
        });

        it('updates draft fields and emits audit event', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-1',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'draft',
            }]));
            mockTxUpdate.mockReturnValue(makeTxUpdateChain([{
                id: 'inv-1',
                amount: '200.00',
            }]));

            const { updateDraftInvoice } = await import('../actions');
            const res = await updateDraftInvoice('inv-1', {
                amount: '200.00',
                notes: 'Adjusted fee',
            });

            expect(res.success).toBe(true);
            expect(mockTxUpdate).toHaveBeenCalled();
            expect(mockTxInsert).toHaveBeenCalled();
        });
    });

    describe('discardDraftInvoice (B3)', () => {
        it('rejects unauthorized roles (e.g. FRONT_DESK)', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(FRONT_DESK_SESSION);

            const { discardDraftInvoice } = await import('../actions');
            await expect(discardDraftInvoice('inv-1'))
                .rejects.toThrow(/Only Managers and Owners can discard draft invoices/);
        });

        it('discards draft by deleting invoice and failing billingRun', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(MANAGER_SESSION);
            getUserAccessibleCentreIds.mockResolvedValue(['centre-1']);

            let callCount = 0;
            mockTxSelect.mockImplementation(() => {
                callCount++;
                if (callCount === 1) {
                    // Invoice lookup
                    return makeTxSelectChain([{
                        id: 'inv-1',
                        organisationId: 'org-1',
                        centreId: 'centre-1',
                        status: 'draft',
                        billingConfigId: 'config-1',
                    }]);
                }
                // Payments count check
                return makeTxSelectChain([{ count: 0 }]);
            });

            const { discardDraftInvoice } = await import('../actions');
            const res = await discardDraftInvoice('inv-1');

            expect(res.success).toBe(true);
            expect(mockTxDelete).toHaveBeenCalled(); // deletes unissued draft invoice (Issue A)
            expect(mockTxUpdate).toHaveBeenCalled(); // sets billingRuns success=false and invoiceId=null
            expect(mockTxInsert).toHaveBeenCalled(); // logs audit event
        });
    });

    describe('issueDraftInvoice + updateInvoiceServiceType serviceType guarantees', () => {
        it('snapshots current family billingConfigs.serviceType="tuition" onto a pre-existing childcare draft at issuance', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            mockDbQuery.billingConfigs.findFirst.mockResolvedValue({ serviceType: 'tuition' });
            mockTxSelect.mockReturnValue(makeTxSelectChain([{
                id: 'inv-ethan',
                organisationId: 'org-1',
                centreId: 'centre-sydenham',
                parentId: 'parent-ethan',
                billingConfigId: 'cfg-ethan',
                status: 'draft',
                serviceType: 'childcare',
                amount: '160.00',
                dueDate: new Date('2026-12-01'),
                invoiceNumber: 'INV-ETHAN1',
            }]));

            const updateChain = makeTxUpdateChain([{
                id: 'inv-ethan',
                status: 'sent',
                serviceType: 'tuition',
            }]);
            mockTxUpdate.mockReturnValue(updateChain);

            const { issueDraftInvoice } = await import('../actions');
            const res = await issueDraftInvoice('inv-ethan');

            expect(res.success).toBe(true);
            expect(updateChain.set).toHaveBeenCalledWith(expect.objectContaining({
                status: 'sent',
                serviceType: 'tuition',
            }));
        });

        it('allows ORG_OWNER or authorised MANAGER to switch serviceType on an unpaid sent invoice and audits', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(MANAGER_SESSION);
            getUserAccessibleCentreIds.mockResolvedValue(['centre-sydenham']);

            let selectCall = 0;
            mockTxSelect.mockImplementation(() => {
                selectCall++;
                if (selectCall === 1) {
                    return makeTxSelectChain([{
                        id: 'inv-sent-1',
                        organisationId: 'org-1',
                        centreId: 'centre-sydenham',
                        parentId: 'parent-ethan',
                        status: 'sent',
                        serviceType: 'childcare',
                        invoiceNumber: 'INV-ETHAN2',
                    }]);
                }
                return makeTxSelectChain([{ count: 0 }]);
            });

            const updateChain = makeTxUpdateChain();
            mockTxUpdate.mockReturnValue(updateChain);
            const insertChain = makeTxInsertChain();
            mockTxInsert.mockReturnValue(insertChain);

            const { updateInvoiceServiceType } = await import('../actions');
            const res = await updateInvoiceServiceType('inv-sent-1', 'tuition');

            expect(res).toEqual({ success: true, serviceType: 'tuition', unchanged: false });
            expect(updateChain.set).toHaveBeenCalledWith(expect.objectContaining({ serviceType: 'tuition' }));
            expect(insertChain.values).toHaveBeenCalledWith(expect.objectContaining({
                eventType: 'invoice_service_type_updated',
            }));
        });

        it('blocks switching serviceType when active or pending payments exist or invoice is paid', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);

            let selectCall = 0;
            mockTxSelect.mockImplementation(() => {
                selectCall++;
                if (selectCall === 1) {
                    return makeTxSelectChain([{
                        id: 'inv-pending-pay',
                        organisationId: 'org-1',
                        centreId: 'centre-1',
                        status: 'sent',
                        serviceType: 'childcare',
                    }]);
                }
                return makeTxSelectChain([{ count: 1 }]);
            });

            const { updateInvoiceServiceType } = await import('../actions');
            await expect(updateInvoiceServiceType('inv-pending-pay', 'tuition'))
                .rejects.toThrow(/active or pending payments/);
            expect(mockTxUpdate).not.toHaveBeenCalled();

            mockTxSelect.mockImplementation(() => makeTxSelectChain([{
                id: 'inv-paid',
                organisationId: 'org-1',
                centreId: 'centre-1',
                status: 'paid',
                serviceType: 'childcare',
            }]));
            await expect(updateInvoiceServiceType('inv-paid', 'tuition'))
                .rejects.toThrow(/draft or unpaid issued invoices/);
        });

        it('rejects FRONT_DESK from changing invoice serviceType', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            (requireTenantSession as any).mockResolvedValue(FRONT_DESK_SESSION);

            const { updateInvoiceServiceType } = await import('../actions');
            await expect(updateInvoiceServiceType('inv-1', 'tuition'))
                .rejects.toThrow(/Only Managers and Owners/);
        });
    });

    describe('recordInvoiceWhatsAppHandoff (WhatsApp Phase 1)', () => {
        it('rejects TUTOR role, cross-centre staff, and draft/void invoices', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            const { recordInvoiceWhatsAppHandoff } = await import('../actions');

            // TUTOR forbidden
            (requireTenantSession as any).mockResolvedValue({
                user: { id: 'user-tutor', organisationId: 'org-1', role: 'TUTOR' },
            });
            expect(await recordInvoiceWhatsAppHandoff('inv-1')).toEqual({
                success: false,
                error: 'Forbidden',
            });

            // Cross-centre MANAGER rejected
            (requireTenantSession as any).mockResolvedValue(MANAGER_SESSION);
            mockDbQuery.invoices.findFirst.mockResolvedValueOnce({
                id: 'inv-1',
                centreId: 'centre-other',
                invoiceNumber: 'INV-001',
                status: 'sent',
                serviceType: 'tuition',
            });
            getUserAccessibleCentreIds.mockResolvedValueOnce(['centre-sydenham']);
            expect(await recordInvoiceWhatsAppHandoff('inv-1')).toEqual({
                success: false,
                error: 'Unauthorized: No access to this centre',
            });

            // Draft / void rejected
            (requireTenantSession as any).mockResolvedValue(OWNER_SESSION);
            mockDbQuery.invoices.findFirst.mockResolvedValueOnce({
                id: 'inv-draft',
                centreId: 'centre-sydenham',
                invoiceNumber: 'INV-DRAFT',
                status: 'draft',
                serviceType: 'tuition',
            });
            expect(await recordInvoiceWhatsAppHandoff('inv-draft')).toEqual({
                success: false,
                error: 'WhatsApp handoff is only available for issued or paid invoices',
            });
        });

        it('records invoice_whatsapp_handoff_opened audit event for authorised staff on issued/paid invoices', async () => {
            const { requireTenantSession } = await import('@/lib/session');
            const { recordInvoiceWhatsAppHandoff } = await import('../actions');

            (requireTenantSession as any).mockResolvedValue(FRONT_DESK_SESSION);
            mockDbQuery.invoices.findFirst.mockResolvedValueOnce({
                id: 'inv-ethan',
                centreId: 'centre-sydenham',
                invoiceNumber: 'INV-PZRJ9Z',
                status: 'sent',
                serviceType: 'tuition',
            });
            getUserAccessibleCentreIds.mockResolvedValueOnce(['centre-sydenham']);
            const insertChain = makeTxInsertChain();
            mockTxInsert.mockReturnValueOnce(insertChain);

            const res = await recordInvoiceWhatsAppHandoff('inv-ethan');
            expect(res).toEqual({ success: true });
            expect(insertChain.values).toHaveBeenCalledWith(
                expect.objectContaining({
                    organisationId: 'org-1',
                    userId: 'user-fd',
                    eventType: 'invoice_whatsapp_handoff_opened',
                })
            );
        });
    });
});

// Active fixtures; archived-centre guard coverage lives in centre-archive.pg-isolated.test.ts.
vi.mock('@/lib/centre-active', () => ({ assertCentreActive: vi.fn().mockResolvedValue(undefined) }));
