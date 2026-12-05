'use server';
import { assertCentreActive } from '@/lib/centre-active';
import { logger } from '@/lib/logger';
/* eslint-disable @typescript-eslint/no-explicit-any */


import { db } from '@/db';
import { children, parents, centres, invoices, payments, auditEvents, billingConfigs, billingRuns, orgMemberships, centreMemberships } from '@/db/schema';
import { eq, ilike, or, and, desc, inArray, sql, ne, isNull } from 'drizzle-orm';
import { requireTenantSession } from '@/lib/session';
import { revalidatePath } from 'next/cache';
import { nanoid } from 'nanoid';
import { readInvoiceEmailStatus, sendAuditedInvoiceEmail, type InvoiceEmailStatus } from './invoice-email-status';
import { isServiceType, normaliseServiceType, type ServiceType } from './service-type';
import { getUserAccessibleCentreIds } from '@/lib/permissions';
import { notifyOwners } from '@/lib/db-notifications';
import { financeEligibleChildSql, getFinanceEligibleChildIds, assertEligibleBillingCoverage, lockEnrolmentForBilling, billingServicePeriod, lockBillingConfiguration } from '@/lib/enrolment/finance-eligibility';
import { assertNotQuarantined } from '@/lib/data-quality/quarantine';
import { recurringInvoiceOverlapSql } from '@/lib/billing/invoice-overlap';
import { recalculateInvoiceStatus } from '@/lib/finance/recalculate-invoice-status';
import {
    canAcceptStaffPayment,
    isPermittedStaffPaymentMethod,
    parseStrictDecimalToPence,
    parseStoredDecimalToPence,
    formatPenceToDecimal,
    toEuropeLondonBusinessDate,
    computePaymentRequestFingerprint,
} from './domain/payment-eligibility';

function isNextControlFlowError(err: unknown): boolean {
    if (err && typeof err === 'object' && 'digest' in err && typeof (err as any).digest === 'string') {
        return (err as any).digest.startsWith('NEXT_');
    }
    return false;
}

async function insertInvoiceAndLog(
    tx: any,
    orgId: string,
    userId: string,
    params: {
        centreId: string;
        parentId: string;
        childId: string | null;
        amount: string;
        invoiceDate: Date;
        dueDate: Date;
        billingPeriodStart?: Date;
        billingPeriodEnd?: Date;
        notes: string | null;
        adhoc?: boolean;
        childName?: string;
        coveredChildrenJson?: any;
        billingConfigId?: string | null;
        serviceType?: ServiceType | null;
    }
) {
    const invoiceNumber = `INV-${nanoid(6).toUpperCase()}`;
    const resolvedServiceType = normaliseServiceType(params.serviceType);
    const [inv] = await tx.insert(invoices).values({
        organisationId: orgId,
        centreId: params.centreId,
        parentId: params.parentId,
        childId: params.childId,
        invoiceNumber,
        amount: params.amount,
        status: 'draft',
        invoiceDate: params.invoiceDate,
        dueDate: params.dueDate,
        billingPeriodStart: params.billingPeriodStart,
        billingPeriodEnd: params.billingPeriodEnd,
        notes: params.notes,
        coveredChildrenJson: params.coveredChildrenJson,
        billingConfigId: params.billingConfigId ?? null,
        serviceType: resolvedServiceType,
    }).returning();

    await tx.insert(auditEvents).values({
        organisationId: orgId,
        userId,
        eventType: 'invoice_created',
        eventData: JSON.stringify({
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            amount: inv.amount,
            adhoc: params.adhoc,
            childName: params.childName,
        })
    });

    return inv;
}

export async function getParents(query: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role as string | undefined;
    if (userRole && !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(userRole)) {
        throw new Error('Forbidden: You do not have permission to view parents');
    }

    let accessibleCentreIds: string[] | null = null;
    if (userRole !== 'ORG_OWNER') {
        accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (accessibleCentreIds.length === 0) {
            return [];
        }
    }

    const matchingChildren = await db.select({ parentId: children.parentId }).from(children).where(
        and(
            eq(children.organisationId, orgId),
            isNull(children.deletedAt),
            financeEligibleChildSql(),
            accessibleCentreIds !== null ? inArray(children.centreId, accessibleCentreIds) : undefined,
            or(
                ilike(children.firstName, `%${query}%`),
                ilike(children.lastName, `%${query}%`)
            )
        )
    ).limit(20);

    const parentIdsFromChildren = matchingChildren.map(c => c.parentId).filter((id): id is string => id !== null);

    const orClauses = [
        ilike(parents.firstName, `%${query}%`),
        ilike(parents.lastName, `%${query}%`),
        ilike(parents.email, `%${query}%`)
    ];

    if (parentIdsFromChildren.length > 0) {
        orClauses.push(inArray(parents.id, parentIdsFromChildren));
    }

    const eligibleFamilies = await db.select({ parentId: children.parentId }).from(children).where(and(
        eq(children.organisationId, orgId), isNull(children.deletedAt), financeEligibleChildSql(),
        accessibleCentreIds !== null ? inArray(children.centreId, accessibleCentreIds) : undefined,
    ));
    const eligibleParentIds = eligibleFamilies.map(child => child.parentId).filter((id): id is string => id !== null);
    if (eligibleParentIds.length === 0) return [];
    const results = await db.query.parents.findMany({
        where: and(
            eq(parents.organisationId, orgId),
            isNull(parents.deletedAt),
            inArray(parents.id, eligibleParentIds),
            or(...orClauses)
        ),
        with: {
            children: { where: and(isNull(children.deletedAt), financeEligibleChildSql()) }
        },
        limit: 10
    });

    if (accessibleCentreIds !== null) {
        return results.map(parent => ({
            ...parent,
            children: (parent.children || []).filter(
                c => !c.deletedAt && c.centreId !== null && accessibleCentreIds!.includes(c.centreId)
            ),
        }));
    }

    return results;
}

export async function getChildrenByParent(parentId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role as string | undefined;
    if (userRole && !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(userRole)) {
        throw new Error('Forbidden: You do not have permission to view children');
    }

    let accessibleCentreIds: string[] | null = null;
    if (userRole !== 'ORG_OWNER') {
        accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (accessibleCentreIds.length === 0) {
            return [];
        }
    }

    const results = await db.query.children.findMany({
        where: and(
            eq(children.parentId, parentId),
            eq(children.organisationId, orgId),
            isNull(children.deletedAt),
            financeEligibleChildSql(),
            accessibleCentreIds !== null ? inArray(children.centreId, accessibleCentreIds) : undefined
        ),
        with: {
            centre: { columns: { id: true, name: true } }
        },
        orderBy: (children, { asc }) => [asc(children.firstName)]
    });

    return results.map(child => ({
        id: child.id,
        firstName: child.firstName,
        lastName: child.lastName,
        centreId: child.centreId || null,
        centreName: child.centre?.name || null,
        schoolYear: child.schoolYear,
    }));
}

/**
 * Milestone 3G, L2a/L2: this function previously checked only that the
 * caller belonged to an organisation — it never verified that the supplied
 * parentId/childIds/centreId actually belonged to that organisation, and had
 * no role restriction at all, unlike every other Finance mutation in this
 * file (deleteInvoice/voidInvoice/resendInvoiceEmail are ORG_OWNER-only;
 * recordPayment/updateInvoiceDate/updateInvoiceNotes/verifyPayment/
 * failPayment allow non-owner + centre-check). This applies the same
 * ORG_OWNER-or-centre-check policy plus explicit org-ownership verification
 * of every caller-supplied id. See
 * project-notes/milestone-3g-finance-audit.md, L2a.
 */
export async function createInvoice(data: {
    parentId: string;
    childIds: string[];
    amount: string;
    invoiceDate: Date;
    dueDate: Date;
    billingPeriodStart?: Date;
    billingPeriodEnd?: Date;
    notes?: string;
    centreId: string;
}) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (!accessibleCentreIds.includes(data.centreId)) {
            throw new Error('Unauthorized: No access to this centre');
        }
    }
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can create invoices');
    }

    // Verify the centre belongs to this organisation
    const centreRecord = await db.query.centres.findFirst({
        where: and(eq(centres.id, data.centreId), eq(centres.organisationId, orgId), isNull(centres.archivedAt)),
        columns: { id: true }
    });
    if (!centreRecord) throw new Error('Centre not found');

    // Verify the parent belongs to this organisation
    const parentRecord = await db.query.parents.findFirst({
        where: and(eq(parents.id, data.parentId), eq(parents.organisationId, orgId)),
        columns: { id: true }
    });
    if (!parentRecord) throw new Error('Parent not found');
    assertNotQuarantined(data.parentId, 'Invoice creation');

    if (data.childIds.length === 0) throw new Error('Select at least one confirmed signed-up student for invoicing');
    const servicePeriod = billingServicePeriod(data.billingPeriodStart, data.billingPeriodEnd);

    // Fetch child names for the description if multiple are selected — org-scoped
    const selectedChildren = data.childIds.length > 0
        ? await db.select().from(children).where(
            and(
                inArray(children.id, data.childIds),
                eq(children.organisationId, orgId),
                eq(children.parentId, data.parentId),
                eq(children.centreId, data.centreId),
                isNull(children.deletedAt),
                financeEligibleChildSql(servicePeriod?.startDate, servicePeriod?.endDate)
            )
        )
        : [];
    if (selectedChildren.length !== data.childIds.length) {
        throw new Error('One or more children not found or do not belong to this family/centre');
    }

    const coveredChildren = selectedChildren.map(c => ({ id: c.id, name: `${c.firstName} ${c.lastName}` }));

    // Check if the family has an existing recurring billing configuration for this centre
    const existingConfig = await db.query.billingConfigs.findFirst({
        where: and(
            eq(billingConfigs.parentId,       data.parentId),
            eq(billingConfigs.centreId,       data.centreId),
            eq(billingConfigs.organisationId, orgId),
        ),
        columns: { id: true, status: true, serviceType: true },
    });

    const billingConfigId = existingConfig?.id || null;
    const configuredServiceType = normaliseServiceType(existingConfig?.serviceType);

    // Execute database operations atomically in a transaction
    const newInvoice = await db.transaction(async (tx) => {
        await assertCentreActive(data.centreId, orgId, tx);
        if (billingConfigId) await lockBillingConfiguration(tx, billingConfigId);
        // If billingPeriodStart is provided, serialize concurrency via advisory lock
        if (data.billingPeriodStart) {
            const periodKey = data.billingPeriodStart.toISOString().split('T')[0];
            const lockKey = billingConfigId
                ? `billing_config:${billingConfigId}:${periodKey}`
                : `manual_invoice:${data.centreId}:${data.parentId}:${periodKey}`;
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
            await lockEnrolmentForBilling(tx, data.childIds);

            // Check if active invoice already exists for this parent, centre, and period
            const existingActive = await tx.query.invoices.findFirst({
                where: and(
                    eq(invoices.organisationId,     orgId),
                    eq(invoices.centreId,           data.centreId),
                    eq(invoices.parentId,           data.parentId),
                    or(eq(invoices.billingPeriodStart, data.billingPeriodStart),
                        data.billingPeriodEnd ? recurringInvoiceOverlapSql(data.childIds, data.billingPeriodStart, data.billingPeriodEnd) : undefined),
                    ne(invoices.status,             'void'),
                ),
            });

            if (existingActive) {
                throw new Error(`An active invoice already exists for this family and billing period (${periodKey})`);
            }
        }

        await lockEnrolmentForBilling(tx, data.childIds);
        assertEligibleBillingCoverage(data.childIds, await getFinanceEligibleChildIds(orgId, data.childIds, tx, { parentId: data.parentId, centreId: data.centreId }, servicePeriod));
        return await insertInvoiceAndLog(tx, session.user.organisationId!, session.user.id, {
            centreId: data.centreId,
            parentId: data.parentId,
            childId: data.childIds[0] || null,
            amount: data.amount,
            invoiceDate: data.invoiceDate,
            dueDate: data.dueDate,
            billingPeriodStart: data.billingPeriodStart,
            billingPeriodEnd: data.billingPeriodEnd,
            notes: data.notes || null,
            coveredChildrenJson: coveredChildren,
            billingConfigId,
            serviceType: configuredServiceType,
        });
    });

    // CMS-FINANCE-INCIDENT-1: Draft creation must NEVER send an issuance/payment-demand email.
    // Emails are dispatched exclusively when a draft is issued via issueDraftInvoice.

    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    if (data.parentId) {
        revalidatePath(`/dashboard/parents/${data.parentId}`);
    }
    return newInvoice;
}

export async function createLegacyFamilyAndInvoice(data: {
    parent: {
        firstName: string;
        lastName: string;
        email: string;
        phone: string;
    };
    children: Array<{
        firstName: string;
        lastName: string;
        schoolYear: string;
    }>;
    invoice: {
        amount: string;
        invoiceDate: Date;
        dueDate: Date;
        billingPeriodStart?: Date;
        billingPeriodEnd?: Date;
        notes?: string;
        centreId: string;
    };
}) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (!accessibleCentreIds.includes(data.invoice.centreId)) {
            throw new Error('Unauthorized: No access to this centre');
        }
    }
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can create invoices');
    }
    const centreRecord = await db.query.centres.findFirst({
        where: and(eq(centres.id, data.invoice.centreId), eq(centres.organisationId, orgId), isNull(centres.archivedAt)),
        columns: { id: true }
    });
    if (!centreRecord) throw new Error('Centre not found');

    return await db.transaction(async (tx) => {
        await assertCentreActive(data.invoice.centreId, orgId, tx);
        // 1. Create Parent
        const [newParent] = await tx.insert(parents).values({
            organisationId: session.user.organisationId!,
            firstName: data.parent.firstName,
            lastName: data.parent.lastName,
            email: data.parent.email,
            phone: data.parent.phone,
            preferredContact: 'email', // Default
        }).returning();

        if (data.children.length === 0) throw new Error('Create at least one existing enrolled student before invoicing this family');

        // 2. Create Children
        const createdChildren = [];
        for (const child of data.children) {
            const [newChild] = await tx.insert(children).values({
                parentId: newParent.id,
                organisationId: session.user.organisationId!,
                centreId: data.invoice.centreId,
                firstName: child.firstName,
                lastName: child.lastName,
                schoolYear: child.schoolYear,
                isRegistered: true,
                registeredAt: new Date(),
            }).returning();
            await tx.insert(auditEvents).values({
                organisationId: session.user.organisationId!,
                userId: session.user.id,
                eventType: 'manual_student_enrolment_confirmed',
                eventData: JSON.stringify({ childId: newChild.id, reason: 'Staff-created existing family and invoice', confirmedAt: new Date().toISOString() }),
            });
            createdChildren.push(newChild);
        }

        // 3. Create Invoice
        const coveredChildren = createdChildren.map(c => ({ id: c.id, name: `${c.firstName} ${c.lastName}` }));

        const newInvoice = await insertInvoiceAndLog(tx, session.user.organisationId!, session.user.id, {
            centreId: data.invoice.centreId,
            parentId: newParent.id,
            childId: createdChildren[0]?.id || null,
            amount: data.invoice.amount,
            invoiceDate: data.invoice.invoiceDate,
            dueDate: data.invoice.dueDate,
            billingPeriodStart: data.invoice.billingPeriodStart,
            billingPeriodEnd: data.invoice.billingPeriodEnd,
            notes: data.invoice.notes || null,
            coveredChildrenJson: coveredChildren,
        });

        revalidatePath('/dashboard/finance');
        revalidatePath('/dashboard/finance/invoices');
        revalidatePath('/dashboard/parents');
        revalidatePath('/dashboard/students');
        return { parent: newParent, children: createdChildren, invoice: newInvoice };
    });
}

export async function createAdHocInvoice(data: {
    parentId?: string;
    newParent?: { firstName: string; lastName: string; email?: string; phone?: string };
    // Free-text child name — stored in notes, printed on PDF, no DB record created
    childName: string;
    amount: string;
    invoiceDate: Date;
    dueDate: Date;
    billingPeriodStart?: Date;
    billingPeriodEnd?: Date;
    notes?: string;
    centreId: string;
}) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (!accessibleCentreIds.includes(data.centreId)) {
            throw new Error('Unauthorized: No access to this centre');
        }
    }
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can create invoices');
    }
    const centreRecord = await db.query.centres.findFirst({
        where: and(eq(centres.id, data.centreId), eq(centres.organisationId, orgId), isNull(centres.archivedAt)),
        columns: { id: true }
    });
    if (!centreRecord) throw new Error('Centre not found');
    let eligibleAdHocChildId: string | undefined;
    const servicePeriod = billingServicePeriod(data.billingPeriodStart, data.billingPeriodEnd);
    if (data.parentId) {
        const existingParent = await db.query.parents.findFirst({
            where: and(eq(parents.id, data.parentId), eq(parents.organisationId, orgId)),
            columns: { id: true }
        });
        if (!existingParent) throw new Error('Parent not found');
        const eligibleChild = await db.query.children.findFirst({
            where: and(eq(children.parentId, data.parentId), eq(children.organisationId, orgId), eq(children.centreId, data.centreId), isNull(children.deletedAt), financeEligibleChildSql(servicePeriod?.startDate, servicePeriod?.endDate)),
            columns: { id: true },
        });
        if (!eligibleChild) throw new Error('Confirm student enrolment before creating a new invoice for this family');
        eligibleAdHocChildId = eligibleChild.id;
    }

    if (!data.parentId) throw new Error('Create and confirm an existing enrolled student before creating an invoice for a new family');

    const adHocFamilyConfig = typeof db.query.billingConfigs?.findFirst === 'function'
        ? await db.query.billingConfigs.findFirst({
            where: and(
                eq(billingConfigs.parentId, data.parentId),
                eq(billingConfigs.centreId, data.centreId),
                eq(billingConfigs.organisationId, orgId),
            ),
            columns: { serviceType: true },
        })
        : null;
    const adHocServiceType = normaliseServiceType(adHocFamilyConfig?.serviceType);

    return await db.transaction(async (tx) => {
        await assertCentreActive(data.centreId, orgId, tx);
        await lockEnrolmentForBilling(tx, [eligibleAdHocChildId!]);
        assertEligibleBillingCoverage([eligibleAdHocChildId!], await getFinanceEligibleChildIds(orgId, [eligibleAdHocChildId!], tx, { parentId: data.parentId!, centreId: data.centreId }, servicePeriod));
        const parentId = data.parentId!;

        // Build ad-hoc child details
        const childLabel = data.childName.trim();
        const coveredChildren = [{ childName: childLabel }];

        const newInvoice = await insertInvoiceAndLog(tx, session.user.organisationId!, session.user.id, {
            centreId: data.centreId,
            parentId,
            childId: null,
            amount: data.amount,
            invoiceDate: data.invoiceDate,
            dueDate: data.dueDate,
            billingPeriodStart: data.billingPeriodStart,
            billingPeriodEnd: data.billingPeriodEnd,
            notes: data.notes || null,
            adhoc: true,
            childName: childLabel,
            coveredChildrenJson: coveredChildren,
            serviceType: adHocServiceType,
        });

        revalidatePath('/dashboard/finance');
        revalidatePath('/dashboard/finance/invoices');
        if (parentId) {
            revalidatePath(`/dashboard/parents/${parentId}`);
        }
        return newInvoice;
    });
}

export async function getInvoiceDetails(invoiceId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(userRole)) {
        throw new Error('Forbidden: Insufficient permissions');
    }
    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        const target = await db.query.invoices.findFirst({
            where: and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)),
            columns: { centreId: true }
        });
        if (!target || !accessibleCentreIds.includes(target.centreId)) {
            throw new Error('Unauthorized: No access to this centre');
        }
    }

    const result = await db.query.invoices.findFirst({
        where: and(
            eq(invoices.id, invoiceId),
            eq(invoices.organisationId, orgId)
        ),
        with: {
            centre: true,
            child: {
                with: {
                    parent: true,
                },
            },
            parent: true,
            payments: {
                orderBy: (payments, { desc }) => [desc(payments.recordedAt)]
            }
        }
    });

    if (!result) return null;

    // Derive childDisplayName: from child record if linked, otherwise covered children list or notes
    let childDisplayName: string | null = null;
    if (result.child) {
        childDisplayName = `${result.child.firstName} ${result.child.lastName}`.trim();
    } else if (result.coveredChildrenJson && Array.isArray(result.coveredChildrenJson)) {
        const covered = result.coveredChildrenJson as any[];
        childDisplayName = covered.map(c => c.name || c.childName || '').filter(Boolean).join(', ');
    } else if (result.notes) {
        // Ad-hoc invoices store "Child: [name]" in notes
        const match = result.notes.match(/Child:\s*(.+)/);
        if (match) childDisplayName = match[1].trim();
    }

    const corrections=await db.query.auditEvents.findMany({where:and(eq(auditEvents.organisationId,orgId),inArray(auditEvents.eventType,['payment_details_corrected','receipt_email_status']),sql`event_data::jsonb->>'invoiceId' = ${invoiceId}`),orderBy:(events,{asc})=>[asc(events.createdAt),asc(events.id)]});
    const receiptEmailStatuses=new Map<string,{status:string;at:Date}>();
    const originalDates=new Map<string,string>();
    const correctionHistory=new Map<string,{id:string;at:Date;reason:string;from:string;to:string}[]>();
    for(const correction of corrections){try{const event=JSON.parse(correction.eventData??'{}');if(correction.eventType==='receipt_email_status' && typeof event.paymentId==='string' && typeof event.status==='string') receiptEmailStatuses.set(event.paymentId,{status:event.status,at:correction.createdAt});
        if(correction.eventType==='payment_details_corrected' && typeof event.paymentId==='string'&&typeof event.previousRecordedAt==='string'){if(!originalDates.has(event.paymentId))originalDates.set(event.paymentId,event.previousRecordedAt);const history=correctionHistory.get(event.paymentId)??[];history.push({id:correction.id,at:correction.createdAt,reason:event.reason,from:event.previousRecordedAt,to:event.correctedRecordedAt});correctionHistory.set(event.paymentId,history);}}catch{/* Historical malformed metadata does not alter payment values. */}}
    return { ...result,payments:result.payments.map(p=>({...p,receiptEmailStatus:receiptEmailStatuses.get(p.id)??null,receiptIdentityDate:originalDates.get(p.id)??p.recordedAt,correctionHistory:correctionHistory.get(p.id)??[]})), childDisplayName, emailStatus: await readInvoiceEmailStatus(invoiceId, orgId) };
}

export interface RecordPaymentParams {
    invoiceId: string;
    amount?: string;
    method: 'tax_free_childcare' | 'other' | 'cash' | 'bank_transfer' | 'stripe' | 'voucher' | 'gocardless' | string;
    transactionReference?: string | null;
    recordedAt: Date | string;
    idempotencyKey?: string | null;
    operationMode?: 'MANUAL_AMOUNT' | 'SETTLE_OUTSTANDING';
}

export type RecordPaymentResult =
    | {
          success: true;
          isReplay: boolean;
          payment: any;
          id: string;
          invoiceId: string;
          amount: string;
          parentId?: string | null;
          warning?: string;
          code?: string;
          error?: string;
          existingPayment?: any;
      }
    | {
          success: false;
          error: string;
          code: string;
          existingPayment?: any;
          isReplay?: boolean;
          payment?: any;
          id?: string;
          invoiceId?: string;
          amount?: string;
          parentId?: string | null;
          warning?: string;
      };

export async function recordPayment(data: RecordPaymentParams): Promise<RecordPaymentResult> {
    try {
        const session = await requireTenantSession();
        if (!session?.user?.id || !session?.user?.organisationId) {
            return { success: false, error: 'Unauthorized', code: 'UNAUTHORIZED' };
        }
        const userId = session.user.id;
        const orgId = session.user.organisationId;

        // 1. Cheap live org membership precheck (avoids acquiring lock if unauthorized)
        const liveOrgMember = await db.query.orgMemberships.findFirst({
            where: and(
                eq(orgMemberships.userId, userId),
                eq(orgMemberships.organisationId, orgId)
            ),
            columns: { role: true }
        });

        if (!liveOrgMember) {
            return { success: false, error: 'User does not belong to this organisation.', code: 'FORBIDDEN_ORG' };
        }

        const allowedRoles = ['ORG_OWNER', 'MANAGER', 'FRONT_DESK'];
        if (!allowedRoles.includes(liveOrgMember.role)) {
            return {
                success: false,
                error: `Role '${liveOrgMember.role}' is not authorized to record payments.`,
                code: 'FORBIDDEN_ROLE'
            };
        }

        // 2. Validate payment method
        if (!isPermittedStaffPaymentMethod(data.method)) {
            if (data.method === 'stripe' || data.method === 'gocardless') {
                return {
                    success: false,
                    error: 'Payment method not permitted for manual recording.',
                    code: 'INVALID_PAYMENT_METHOD'
                };
            }
            return {
                success: false,
                error: `Invalid payment method '${data.method}'.`,
                code: 'INVALID_PAYMENT_METHOD'
            };
        }

        // 3. Amount & Operation Mode Validation
        const operationMode = data.operationMode || 'MANUAL_AMOUNT';
        let amountPence: number | null = null;
        if (operationMode === 'MANUAL_AMOUNT') {
            if (!data.amount) {
                return { success: false, error: 'Amount is required for manual payment recording.', code: 'INVALID_AMOUNT' };
            }
            try {
                amountPence = parseStrictDecimalToPence(data.amount);
            } catch (err) {
                return {
                    success: false,
                    error: err instanceof Error ? err.message : 'Invalid amount format',
                    code: 'INVALID_AMOUNT'
                };
            }
            if (amountPence <= 0) {
                return { success: false, error: 'Payment amount must be greater than zero.', code: 'INVALID_AMOUNT' };
            }
        }

        // 4. Normalise Date & Transaction Reference
        let businessDate: string;
        try {
            businessDate = toEuropeLondonBusinessDate(data.recordedAt);
        } catch {
            return { success: false, error: 'Invalid recorded date.', code: 'INVALID_DATE' };
        }
        const normalizedRef = data.transactionReference?.trim() || null;

        // 5. Generate versioned request fingerprint if idempotencyKey is supplied
        const requestFingerprint = data.idempotencyKey
            ? computePaymentRequestFingerprint({
                  operationMode,
                  method: data.method,
                  recordedAt: businessDate,
                  transactionReference: normalizedRef,
                  amountPence,
              })
            : null;

        // 6. Execute in transaction with transaction-scoped lock timeout
        const txResult = await db.transaction(async (tx) => {
            // SET LOCAL lock_timeout is strictly scoped to this transaction
            await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);

            // Deterministic row lock on invoice scoped to organisationId
            const [lockedInvoice] = await tx
                .select()
                .from(invoices)
                .where(and(eq(invoices.id, data.invoiceId), eq(invoices.organisationId, orgId)))
                .for('update');

            if (!lockedInvoice) {
                return { success: false, error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' } as const;
            }

            await assertCentreActive(lockedInvoice.centreId, orgId, tx);

            // In-transaction live authorization re-check
            const [txOrgMember] = await tx
                .select({ role: orgMemberships.role })
                .from(orgMemberships)
                .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.organisationId, orgId)));

            if (!txOrgMember || !allowedRoles.includes(txOrgMember.role)) {
                return { success: false, error: 'Unauthorized: insufficient role permissions.', code: 'FORBIDDEN_ROLE' } as const;
            }

            if (txOrgMember.role !== 'ORG_OWNER') {
                const [centreMember] = await tx
                    .select()
                    .from(centreMemberships)
                    .where(and(
                        eq(centreMemberships.userId, userId),
                        eq(centreMemberships.centreId, lockedInvoice.centreId)
                    ));

                if (!centreMember) {
                    return { success: false, error: 'Unauthorized: No access to this centre', code: 'FORBIDDEN_CENTRE' } as const;
                }
            }

            // Idempotency check inside transaction
            if (data.idempotencyKey) {
                const [existingPayment] = await tx
                    .select()
                    .from(payments)
                    .where(and(
                        eq(payments.invoiceId, data.invoiceId),
                        eq(payments.idempotencyKey, data.idempotencyKey)
                    ));

                if (existingPayment) {
                    if (existingPayment.requestFingerprint === requestFingerprint) {
                        // Idempotent replay: return existing payment with zero mutations
                        return {
                            success: true,
                            isReplay: true,
                            payment: existingPayment,
                            ...existingPayment,
                            parentId: lockedInvoice.parentId,
                        } as const;
                    } else {
                        // Conflict: same key, different payload
                        return {
                            success: false,
                            error: 'Payment idempotency key already used with different parameters.',
                            code: 'IDEMPOTENCY_CONFLICT',
                            existingPayment: {
                                id: existingPayment.id,
                                amount: existingPayment.amount,
                                method: existingPayment.method,
                                recordedAt: existingPayment.recordedAt,
                                status: existingPayment.status,
                                transactionReference: existingPayment.transactionReference,
                            }
                        } as const;
                    }
                }
            }

            // Lifecycle check: reject draft/void; accept sent/partially_paid/paid
            const lifecycleCheck = canAcceptStaffPayment(lockedInvoice.status);
            if (!lifecycleCheck.accepted) {
                return {
                    success: false,
                    error: lifecycleCheck.reason!,
                    code: lifecycleCheck.code!
                } as const;
            }

            // Calculate current verified balance
            const allPayments = await tx
                .select({ amount: payments.amount, status: payments.status })
                .from(payments)
                .where(eq(payments.invoiceId, data.invoiceId));

            const totalVerifiedPence = allPayments
                .filter(p => p.status === 'verified')
                .reduce((sum, p) => sum + parseStoredDecimalToPence(p.amount), 0);

            const invoiceAmountPence = parseStoredDecimalToPence(lockedInvoice.amount);
            const remainingPence = invoiceAmountPence - totalVerifiedPence;

            let finalAmountPence: number;
            if (operationMode === 'SETTLE_OUTSTANDING') {
                if (remainingPence <= 0) {
                    return {
                        success: false,
                        error: 'Invoice has no outstanding balance due.',
                        code: 'ALREADY_SETTLED'
                    } as const;
                }
                finalAmountPence = remainingPence;
            } else {
                finalAmountPence = amountPence!;
            }

            const finalAmountStr = formatPenceToDecimal(finalAmountPence);
            const isOverpaid = (totalVerifiedPence + finalAmountPence) > invoiceAmountPence;

            // Insert payment record
            const [newPayment] = await tx.insert(payments).values({
                invoiceId: data.invoiceId,
                amount: finalAmountStr,
                method: data.method as any,
                status: 'verified',
                transactionReference: normalizedRef,
                recordedAt: new Date(data.recordedAt),
                idempotencyKey: data.idempotencyKey || null,
                requestFingerprint: requestFingerprint,
            }).returning();

            // Recalculate invoice status
            await recalculateInvoiceStatus(tx, data.invoiceId);

            // Insert audit row
            await tx.insert(auditEvents).values({
                organisationId: orgId,
                userId: userId,
                eventType: 'payment_recorded',
                eventData: JSON.stringify({
                    invoiceId: data.invoiceId,
                    paymentId: newPayment.id,
                    amount: finalAmountStr,
                    method: data.method,
                    idempotencyKey: data.idempotencyKey || null,
                    warning: isOverpaid ? 'Payment resulted in overpayment.' : undefined
                })
            });

            return {
                success: true,
                isReplay: false,
                payment: newPayment,
                ...newPayment,
                parentId: lockedInvoice.parentId,
                warning: isOverpaid ? 'Payment resulted in overpayment.' : undefined
            } as const;
        });

        if (!txResult.success) {
            return txResult;
        }

        // 7. Post-transaction revalidations & side effects
        revalidatePath(`/dashboard/finance/invoices/${data.invoiceId}`);
        revalidatePath('/dashboard/finance');
        revalidatePath('/dashboard/finance/invoices');
        if (txResult.parentId) {
            revalidatePath(`/dashboard/parents/${txResult.parentId}`);
        }
        revalidatePath('/portal/billing');

        // Recording a payment never emails the parent. Keep internal owner notifications only.
        if (!txResult.isReplay) {
            notifyOwners({
                orgId,
                type: 'system',
                title: 'Payment Recorded',
                message: `A £${Number(txResult.amount).toFixed(2)} payment (${data.method.replace('_', ' ')}) has been recorded.`,
            }).catch(() => {});


        }

        return txResult;
    } catch (err: any) {
        if (isNextControlFlowError(err)) {
            throw err;
        }

        // Map PostgreSQL lock timeout SQLSTATE 55P03
        if (err?.code === '55P03' || /55P03/i.test(String(err)) || /lock_timeout/i.test(String(err))) {
            return {
                success: false,
                error: 'Operation timed out waiting for invoice lock.',
                code: 'LOCK_TIMEOUT'
            };
        }

        // Map PostgreSQL unique violation 23505 on idempotency key race
        if (err?.code === '23505' && data.idempotencyKey) {
            try {
                const [existing] = await db
                    .select()
                    .from(payments)
                    .where(and(
                        eq(payments.invoiceId, data.invoiceId),
                        eq(payments.idempotencyKey, data.idempotencyKey)
                    ));

                if (existing) {
                    const businessDate = toEuropeLondonBusinessDate(data.recordedAt);
                    const normalizedRef = data.transactionReference?.trim() || null;
                    const opMode = data.operationMode || 'MANUAL_AMOUNT';
                    const amtPence = opMode === 'MANUAL_AMOUNT' && data.amount ? parseStrictDecimalToPence(data.amount) : null;
                    const expectedFp = computePaymentRequestFingerprint({
                        operationMode: opMode,
                        method: data.method,
                        recordedAt: businessDate,
                        transactionReference: normalizedRef,
                        amountPence: amtPence,
                    });

                    if (existing.requestFingerprint === expectedFp) {
                        return {
                            success: true,
                            isReplay: true,
                            payment: existing,
                            ...existing,
                        };
                    } else {
                        return {
                            success: false,
                            error: 'Payment idempotency key already used with different parameters.',
                            code: 'IDEMPOTENCY_CONFLICT',
                            existingPayment: existing
                        };
                    }
                }
            } catch (innerErr) {
                logger.error('[recordPayment] Error during 23505 race resolution:', innerErr);
            }
        }

        logger.error('[recordPayment] Unexpected error:', err);
        return {
            success: false,
            error: err instanceof Error ? err.message : 'An unexpected error occurred while recording payment.',
            code: 'INTERNAL_ERROR'
        };
    }
}


async function updateInvoiceMetadataField(
    invoiceId: string,
    updates: Partial<typeof invoices.$inferInsert>,
    eventType: string,
    eventData: Record<string, unknown>,
) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER'].includes(userRole)) {
        throw new Error('Forbidden: Only Owner or Manager can update invoice metadata');
    }
    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        const invoice = await db.query.invoices.findFirst({
            where: and(
                eq(invoices.id, invoiceId),
                eq(invoices.organisationId, orgId)
            ),
            columns: { centreId: true }
        });
        if (!invoice || !accessibleCentreIds.includes(invoice.centreId)) {
            throw new Error('Unauthorized: No access to this centre');
        }
    }

    const result = await db.transaction(async (tx) => {
        const [updatedInvoice] = await tx
            .update(invoices)
            .set({ ...updates, updatedAt: new Date() })
            .where(and(
                eq(invoices.id, invoiceId),
                eq(invoices.organisationId, orgId)
            ))
            .returning();

        if (!updatedInvoice) throw new Error('Invoice not found');
        await assertCentreActive(updatedInvoice.centreId, orgId, tx);

        await tx.insert(auditEvents).values({
            organisationId: orgId,
            userId: session.user.id,
            eventType,
            eventData: JSON.stringify(eventData)
        });

        return updatedInvoice;
    });

    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    return result;
}

export async function updateInvoiceDate(invoiceId: string, newInvoiceDate: Date) {
    return updateInvoiceMetadataField(
        invoiceId,
        { invoiceDate: newInvoiceDate },
        'invoice_date_updated',
        { invoiceId, newInvoiceDate }
    );
}

export async function updateInvoiceNotes(invoiceId: string, notes: string | null) {
    return updateInvoiceMetadataField(
        invoiceId,
        { notes: notes || null },
        'invoice_notes_updated',
        { invoiceId, notes }
    );
}


export async function deleteInvoice(invoiceId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    if ((session.user as any).role !== 'ORG_OWNER') throw new Error('Only Owner can delete invoices');

    const result = await db.transaction(async (tx) => {
        const invoice = await tx.query.invoices.findFirst({
            where: eq(invoices.id, invoiceId),
            with: { payments: true }
        });

        if (!invoice) throw new Error('Invoice not found');
        await assertCentreActive(invoice.centreId, session.user.organisationId!, tx);
        if (invoice.organisationId !== session.user.organisationId) throw new Error('Unauthorized');

        if (invoice.status !== 'draft') {
            throw new Error('Only draft invoices can be deleted. Use voidInvoice instead.');
        }

        if (invoice.payments && invoice.payments.length > 0) {
            throw new Error('Cannot delete this draft because payment records are associated with it. Review the payment records before continuing.');
        }

        if (invoice.billingConfigId && typeof (tx as any).update === 'function') {
            await tx.update(billingRuns)
                .set({
                    success: false,
                    errorLog: `Draft deleted by owner ${session.user.id}`,
                    invoiceId: null,
                })
                .where(eq(billingRuns.invoiceId, invoiceId));
        }

        await tx.insert(auditEvents).values({
            organisationId: session.user.organisationId,
            userId: session.user.id,
            eventType: 'invoice_deleted',
            eventData: JSON.stringify({ invoiceId })
        });

        await tx.delete(invoices).where(eq(invoices.id, invoiceId));
        return invoice;
    });

    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    if (result.parentId) {
        revalidatePath(`/dashboard/parents/${result.parentId}`);
    }

    return { success: true };
}

export async function voidInvoice(invoiceId: string) {
    const session = await requireTenantSession();
    const orgId = session?.user?.organisationId;
    if (!orgId) throw new Error('Unauthorized');
    if ((session.user as any).role !== 'ORG_OWNER') throw new Error('Only Owner can void invoices');

    // Run the lookup, validation, update, and log inside the transaction
    const invoice = await db.transaction(async (tx) => {
        const inv = await tx.query.invoices.findFirst({
            where: and(
                eq(invoices.id, invoiceId),
                eq(invoices.organisationId, orgId),
            ),
        });

        if (!inv) throw new Error('Invoice not found');
        await assertCentreActive(inv.centreId, orgId, tx);
        if (inv.status === 'void') throw new Error('Invoice is already voided');

        // Count verified payments — these block void
        const verifiedPayments = await tx.query.payments.findMany({
            where: and(
                eq(payments.invoiceId, invoiceId),
                eq(payments.status, 'verified')
            ),
            columns: { id: true, amount: true },
        });
        if (verifiedPayments.length > 0) {
            const verifiedTotal = verifiedPayments.reduce((s, p) => s + Number(p.amount), 0);
            throw new Error(
                `This invoice has ${verifiedPayments.length} verified payment(s) totalling £${verifiedTotal.toFixed(2)}. ` +
                `Reverse the verified payments before voiding this invoice.`
            );
        }

        // Section 11 / Critic Policy: Pending payments represent unresolved financial activity
        // (e.g. parent voucher submissions in flight). Block void until staff accept or reject them.
        const pendingPayments = await tx.query.payments.findMany({
            where: and(
                eq(payments.invoiceId, invoiceId),
                eq(payments.status, 'pending')
            ),
            columns: { id: true, amount: true },
        });
        if (pendingPayments.length > 0) {
            const pendingTotal = pendingPayments.reduce((s, p) => s + Number(p.amount), 0);
            throw new Error(
                `This invoice has ${pendingPayments.length} pending payment(s) totalling £${pendingTotal.toFixed(2)}. ` +
                `Please verify or reject pending payments before voiding this invoice.`
            );
        }

        await tx
            .update(invoices)
            .set({ status: 'void', updatedAt: new Date() })
            .where(eq(invoices.id, invoiceId));


        await tx.insert(auditEvents).values({
            organisationId: orgId,
            userId: session.user.id,
            eventType: 'invoice_voided',
            eventData: JSON.stringify({ invoiceId })
        });

        return inv;
    });

    // Revalidate paths using the safely retrieved invoice parentId
    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    if (invoice.parentId) {
        revalidatePath(`/dashboard/parents/${invoice.parentId}`);
    }

    return { success: true };
}

export async function verifyPayment(paymentId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');

    const callerRole = (session.user as any).role as string | undefined;
    if (!callerRole || !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(callerRole)) {
        throw new Error('Forbidden: Insufficient permissions to verify payments');
    }

    return await db.transaction(async (tx) => {
        // 1. Fetch payment and its invoice
        const payment = await tx.query.payments.findFirst({
            where: eq(payments.id, paymentId),
            with: { invoice: true }
        });

        if (!payment || !payment.invoice) throw new Error('Payment not found');
        await assertCentreActive(payment.invoice.centreId, session.user.organisationId!, tx);
        if (payment.status === 'verified') throw new Error('Payment is already verified');
        if (payment.invoice.organisationId !== session.user.organisationId) throw new Error('Unauthorized');

        const userRole = (session.user as any).role;
        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(payment.invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
        }

        // 2. Mark payment as verified
        await tx.update(payments)
            .set({ status: 'verified', updatedAt: new Date() })
            .where(eq(payments.id, paymentId));

        // 3. Recalculate invoice status
        await recalculateInvoiceStatus(tx, payment.invoiceId);

        await tx.insert(auditEvents).values({
            organisationId: session.user.organisationId,
            userId: session.user.id,
            eventType: 'payment_verified',
            eventData: JSON.stringify({ paymentId, invoiceId: payment.invoiceId, amount: payment.amount })
        });

        revalidatePath('/dashboard/finance');
        revalidatePath('/dashboard/finance/invoices');
        revalidatePath(`/dashboard/finance/invoices/${payment.invoiceId}`);
        if (payment.invoice.parentId) {
            revalidatePath(`/dashboard/parents/${payment.invoice.parentId}`);
        }
        return { success: true };
    });
}

export async function failPayment(paymentId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER'].includes(userRole)) {
        throw new Error('Forbidden: Only Owner or Manager can mark payments as failed');
    }

    return await db.transaction(async (tx) => {
        const payment = await tx.query.payments.findFirst({
            where: eq(payments.id, paymentId),
            with: { invoice: true }
        });

        if (!payment || !payment.invoice) throw new Error('Payment not found');
        await assertCentreActive(payment.invoice.centreId, session.user.organisationId!, tx);
        if (payment.invoice.organisationId !== session.user.organisationId) throw new Error('Unauthorized');

        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(payment.invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
        }

        if (payment.status === 'verified') {
            throw new Error('Verified payments cannot be marked failed. Use reversePayment instead.');
        }
        await tx.update(payments)
            .set({ status: 'failed', updatedAt: new Date() })
            .where(eq(payments.id, paymentId));

        await recalculateInvoiceStatus(tx, payment.invoiceId);

        await tx.insert(auditEvents).values({
            organisationId: session.user.organisationId!,
            userId: session.user.id!,
            eventType: 'payment_failed',
            eventData: JSON.stringify({ paymentId, invoiceId: payment.invoiceId, amount: payment.amount, previousStatus: payment.status })
        });

        revalidatePath('/dashboard/finance');
        revalidatePath('/dashboard/finance/invoices');
        revalidatePath(`/dashboard/finance/invoices/${payment.invoiceId}`);
        if (payment.invoice.parentId) {
            revalidatePath(`/dashboard/parents/${payment.invoice.parentId}`);
        }
        return { success: true };
    });
}

export async function reversePayment(
    paymentId: string,
    reason: string
): Promise<{ success: boolean; error?: string }> {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');

    const trimmedReason = reason.trim();
    if (!trimmedReason || trimmedReason.length > 500) {
        throw new Error('Invalid reason for reversal.');
    }

    return await db.transaction(async (tx) => {
        const payment = await tx.query.payments.findFirst({
            where: eq(payments.id, paymentId),
            with: { invoice: true }
        });

        if (!payment || !payment.invoice) throw new Error('Payment not found');
        await assertCentreActive(payment.invoice.centreId, session.user.organisationId!, tx);
        if (payment.invoice.organisationId !== session.user.organisationId) throw new Error('Unauthorized');

        const userRole = (session.user as any).role;
        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(payment.invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
            if (userRole !== 'MANAGER') {
                throw new Error('Unauthorized');
            }
        }

        if (payment.status !== 'verified') {
            throw new Error('This payment has already been corrected or is not eligible for reversal.');
        }

        const [updated] = await tx.update(payments)
            .set({ status: 'reversed', reversalReason: trimmedReason, reversedAt: new Date(), updatedAt: new Date() })
            .where(and(eq(payments.id, paymentId), eq(payments.status, 'verified')))
            .returning({ id: payments.id });

        if (!updated) {
            throw new Error('This payment has already been corrected or is not eligible for reversal.');
        }

        if (payment.invoice.status !== 'void') {
            await recalculateInvoiceStatus(tx, payment.invoiceId);
        }

        await tx.insert(auditEvents).values({
            organisationId: session.user.organisationId,
            userId: session.user.id,
            eventType: 'payment_reversed',
            eventData: JSON.stringify({
                paymentId,
                invoiceId: payment.invoiceId,
                invoiceNumber: payment.invoice.invoiceNumber,
                amount: payment.amount,
                method: payment.method,
                reason: trimmedReason,
                previousStatus: 'verified',
                invoiceWasVoid: payment.invoice.status === 'void',
            })
        });

        revalidatePath('/dashboard/finance');
        revalidatePath('/dashboard/finance/invoices');
        revalidatePath(`/dashboard/finance/invoices/${payment.invoiceId}`);
        if (payment.invoice.parentId) {
            revalidatePath(`/dashboard/parents/${payment.invoice.parentId}`);
        }
        return { success: true };
    });
}

// ─── Resend Invoice Email ───────────────────────────────────────────────────

/**
 * Manually resend the invoice notification email to the parent.
 * Only allowed for invoices that are not already paid or voided.
 */
export async function resendInvoiceEmail(invoiceId: string): Promise<{ success: boolean; error?: string; emailStatus?: InvoiceEmailStatus }> {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) return { success: false, error: 'Unauthorized' };
    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        return { success: false, error: 'Insufficient permissions' };
    }

    const invoice = await db.query.invoices.findFirst({
        where: and(
            eq(invoices.id, invoiceId),
            eq(invoices.organisationId, session.user.organisationId)
        ),
        with: {
            parent: { columns: { firstName: true, email: true } },
            centre: { columns: { name: true } },
        },
    });

    if (!invoice) return { success: false, error: 'Invoice not found' };
    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (!invoice.centreId || !accessibleCentreIds.includes(invoice.centreId)) {
            return { success: false, error: 'Unauthorized: No access to this centre' };
        }
    }
    try { await assertCentreActive(invoice.centreId, session.user.organisationId); }
    catch { return { success: false, error: 'Centre not found or archived' }; }
    if (invoice.status === 'paid') return { success: false, error: 'This invoice is already marked as paid.' };
    if (invoice.status === 'void') return { success: false, error: 'Cannot send a voided invoice.' };
    if (invoice.status === 'draft') return { success: false, error: 'Issue the draft first, then choose Send invoice by email separately.' };

    const parentEmail = invoice.parent?.email;
    const parentName = invoice.parent?.firstName ?? 'Parent';
    const centreName = invoice.centre?.name ?? 'After School Club';
    const portalUrl = `${process.env.NEXTAUTH_URL || ''}/portal/billing`;

    if (!parentEmail) {
        return { success: false, error: 'No email address on file for this parent.' };
    }

    const emailStatus = await sendAuditedInvoiceEmail({
        invoiceId, organisationId: session.user.organisationId, userId: session.user.id,
        parentFirstName: parentName, parentEmail, invoiceNumber: invoice.invoiceNumber,
        amount: Number(invoice.amount), dueDate: invoice.dueDate ?? new Date(),
        billingPeriodStart: invoice.billingPeriodStart, billingPeriodEnd: invoice.billingPeriodEnd,
        serviceType: normaliseServiceType(invoice.serviceType),
        centreName, portalUrl,
    });
    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    return emailStatus.status === 'accepted'
        ? { success: true, emailStatus }
        : { success: false, emailStatus, error: 'Invoice remains issued. Email was not confirmed as accepted; check its status before retrying.' };
}

// ─── Category B: Draft Invoice Lifecycle Actions ─────────────────────────────

/**
 * Transition a draft invoice to 'sent' (issued) status (§13, B1).
 * Idempotent, enforced with row-locking, checks amount > 0 and dueDate,
 * updates status and logs audit evidence. It never dispatches email or parent notifications.
 */
export async function issueDraftInvoice(invoiceId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    // RBAC: Manager or Owner
    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can issue draft invoices');
    }

    // Inside transaction with row locking
    const result = await db.transaction(async (tx) => {
        const [invoice] = await tx.select()
            .from(invoices)
            .where(and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)))
            .for('update');

        if (!invoice) throw new Error('Invoice not found');
        await assertCentreActive(invoice.centreId, orgId, tx);

        // Centre access check
        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
        }

        // Idempotency: if already sent/partially_paid/paid, return success without re-issuing
        if (invoice.status === 'sent' || invoice.status === 'partially_paid' || invoice.status === 'paid') {
            return { alreadyIssued: true, invoice };
        }

        if (invoice.status !== 'draft') {
            throw new Error(`Cannot issue invoice: Status is ${invoice.status}`);
        }

        const numAmount = Number(invoice.amount);
        if (!numAmount || isNaN(numAmount) || numAmount <= 0) {
            throw new Error('Invoice cannot be issued without a valid amount greater than zero');
        }

        if (!invoice.dueDate) {
            throw new Error('Invoice cannot be issued without a due date');
        }

        const snapshotIds = Array.isArray(invoice.coveredChildrenJson)
            ? invoice.coveredChildrenJson.flatMap((child: { id?: string }) => typeof child.id === 'string' ? [child.id] : [])
            : [];
        const coveredIds = snapshotIds.length > 0 ? snapshotIds : invoice.childId ? [invoice.childId] : [];
        const servicePeriod = billingServicePeriod(invoice.billingPeriodStart, invoice.billingPeriodEnd);
        if (invoice.billingConfigId) await lockBillingConfiguration(tx, invoice.billingConfigId);
        if (coveredIds.length > 0) {
            await lockEnrolmentForBilling(tx, coveredIds);
            const eligibleCovered = await tx.select({ id: children.id }).from(children).where(and(
                inArray(children.id, coveredIds), eq(children.parentId, invoice.parentId),
                eq(children.organisationId, orgId), eq(children.centreId, invoice.centreId),
                isNull(children.deletedAt), financeEligibleChildSql(servicePeriod?.startDate, servicePeriod?.endDate),
            ));
            assertEligibleBillingCoverage(coveredIds, new Set(eligibleCovered.map(child => child.id)));
        } else {
            const eligibleFamily = await tx.select({ id: children.id }).from(children).where(and(
                eq(children.parentId, invoice.parentId), eq(children.organisationId, orgId),
                eq(children.centreId, invoice.centreId), isNull(children.deletedAt), financeEligibleChildSql(servicePeriod?.startDate, servicePeriod?.endDate),
            )).limit(1);
            if (eligibleFamily.length === 0) throw new Error('Confirm student enrolment before issuing this draft invoice');
            await lockEnrolmentForBilling(tx, [eligibleFamily[0].id]);
            assertEligibleBillingCoverage([eligibleFamily[0].id], await getFinanceEligibleChildIds(orgId, [eligibleFamily[0].id], tx, { parentId: invoice.parentId, centreId: invoice.centreId }, servicePeriod));
        }

        if (servicePeriod && (invoice.billingConfigId || coveredIds.length > 0)) {
            const overlapping = await tx.query.invoices.findFirst({ where: and(
                eq(invoices.organisationId, orgId), eq(invoices.parentId, invoice.parentId),
                eq(invoices.centreId, invoice.centreId), ne(invoices.id, invoice.id), ne(invoices.status, 'void'),
                recurringInvoiceOverlapSql(coveredIds, new Date(servicePeriod.startDate), new Date(servicePeriod.endDate)),
            ) });
            if (overlapping && overlapping.id !== invoice.id) throw new Error('This draft overlaps an existing family invoice. Review coverage before issuance; no automatic proration or credit has been applied.');
        }

        let resolvedServiceType = normaliseServiceType(invoice.serviceType);
        if (typeof tx.query?.billingConfigs?.findFirst === 'function') {
            const activeFamilyConfig = invoice.billingConfigId
                ? await tx.query.billingConfigs.findFirst({
                    where: and(
                        eq(billingConfigs.id, invoice.billingConfigId),
                        eq(billingConfigs.organisationId, orgId),
                    ),
                    columns: { serviceType: true },
                })
                : invoice.parentId && invoice.centreId
                    ? await tx.query.billingConfigs.findFirst({
                        where: and(
                            eq(billingConfigs.organisationId, orgId),
                            eq(billingConfigs.centreId, invoice.centreId),
                            eq(billingConfigs.parentId, invoice.parentId),
                        ),
                        columns: { serviceType: true },
                    })
                    : null;
            if (activeFamilyConfig?.serviceType) {
                resolvedServiceType = normaliseServiceType(activeFamilyConfig.serviceType);
            }
        }

        const [updated] = await tx.update(invoices)
            .set({ status: 'sent', serviceType: resolvedServiceType, updatedAt: new Date() })
            .where(eq(invoices.id, invoiceId))
            .returning();

        await tx.insert(auditEvents).values({
            organisationId: orgId,
            userId: session.user.id,
            eventType: 'invoice_issued',
            eventData: JSON.stringify({
                invoiceId,
                invoiceNumber: invoice.invoiceNumber,
                amount: invoice.amount,
                serviceType: resolvedServiceType,
                issuedBy: session.user.id,
            }),
        });

        await tx.insert(auditEvents).values({ organisationId: orgId, userId: session.user.id,
            eventType: 'invoice_email_status', eventData: JSON.stringify({ invoiceId, status: 'not_requested', attemptedAt: '' }) });
        return { alreadyIssued: false, invoice: updated };
    });

    // Issuance changes accounting status only. Sending requires a separate action.
    const emailStatus: InvoiceEmailStatus | null = result.alreadyIssued ? null : { status: 'not_requested', attemptedAt: '' };

    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    return { success: true, alreadyIssued: result.alreadyIssued, invoiceId: result.invoice.id, emailStatus };
}

export interface UpdateDraftInvoiceData {
    amount?: string | number;
    dueDate?: Date;
    invoiceDate?: Date;
    billingPeriodStart?: Date;
    billingPeriodEnd?: Date;
    billingPeriodLabel?: string;
    notes?: string | null;
    childIds?: string[];
}

/**
 * Edit fields of a draft invoice before issuance (§14, B2).
 * Strictly guards against modifying issued or void invoices.
 */
export async function updateDraftInvoice(invoiceId: string, data: UpdateDraftInvoiceData) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can edit draft invoices');
    }

    const updated = await db.transaction(async (tx) => {
        const [invoice] = await tx.select()
            .from(invoices)
            .where(and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)))
            .for('update');

        if (!invoice) throw new Error('Invoice not found');
        await assertCentreActive(invoice.centreId, orgId, tx);

        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
        }

        if (invoice.status !== 'draft') {
            throw new Error(`Invoice cannot be edited after issuance. Status: ${invoice.status}`);
        }

        let coveredChildrenJson = invoice.coveredChildrenJson;
        if (data.childIds !== undefined) {
            if (data.childIds.length > 0) {
                const validChildren = await tx.select()
                    .from(children)
                    .where(
                        and(
                            inArray(children.id, data.childIds),
                            eq(children.organisationId, orgId),
                            eq(children.parentId, invoice.parentId),
                            eq(children.centreId, invoice.centreId),
                            isNull(children.deletedAt),
                            financeEligibleChildSql(),
                        )
                    );
                if (validChildren.length !== data.childIds.length) {
                    throw new Error('One or more children not found or do not belong to this family/centre');
                }
                coveredChildrenJson = validChildren.map(c => ({ id: c.id, name: `${c.firstName} ${c.lastName}` }));
            } else {
                coveredChildrenJson = [];
            }
        }

        const updateSet: Record<string, any> = { updatedAt: new Date() };
        if (data.amount !== undefined) {
            const num = Number(data.amount);
            if (isNaN(num) || num < 0) throw new Error('Invalid invoice amount');
            updateSet.amount = num.toFixed(2);
        }
        if (data.dueDate !== undefined) updateSet.dueDate = data.dueDate;
        if (data.invoiceDate !== undefined) updateSet.invoiceDate = data.invoiceDate;
        if (data.billingPeriodStart !== undefined) updateSet.billingPeriodStart = data.billingPeriodStart;
        if (data.billingPeriodEnd !== undefined) updateSet.billingPeriodEnd = data.billingPeriodEnd;
        if (data.billingPeriodLabel !== undefined) updateSet.billingPeriodLabel = data.billingPeriodLabel;
        if (data.notes !== undefined) updateSet.notes = data.notes;
        if (data.childIds !== undefined) updateSet.coveredChildrenJson = coveredChildrenJson;

        const [res] = await tx.update(invoices)
            .set(updateSet)
            .where(eq(invoices.id, invoiceId))
            .returning();

        await tx.insert(auditEvents).values({
            organisationId: orgId,
            userId: session.user.id,
            eventType: 'invoice_draft_updated',
            eventData: JSON.stringify({
                invoiceId,
                updatedFields: Object.keys(data),
            }),
        });

        return res;
    });

    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    return { success: true, invoice: updated };
}

/**
 * Discard a draft invoice before issuance (§18, B3).
 * Marks invoice as 'void' and marks linked billingRuns row as success=false
 * so the period can be legitimately regenerated if desired.
 */
export async function discardDraftInvoice(invoiceId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can discard draft invoices');
    }

    const result = await db.transaction(async (tx) => {
        const [invoice] = await tx.select()
            .from(invoices)
            .where(and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)))
            .for('update');

        if (!invoice) throw new Error('Invoice not found');
        await assertCentreActive(invoice.centreId, orgId, tx);

        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
        }

        if (invoice.status !== 'draft') {
            throw new Error(`Only draft invoices can be discarded. Status: ${invoice.status}`);
        }

        // Verify zero payments
        const paymentCount = await tx.select({ count: sql<number>`count(*)` })
            .from(payments)
            .where(eq(payments.invoiceId, invoiceId));
        if (Number(paymentCount[0]?.count ?? 0) > 0) {
            throw new Error('Cannot discard invoice with associated payments');
        }

        // If invoice was created from a billing config, mark the billingRun as success=false
        // and null the invoiceId pointer so no dangling pointer remains (§18, Issue A)
        if (invoice.billingConfigId) {
            await tx.update(billingRuns)
                .set({
                    success: false,
                    errorLog: `Draft discarded by user ${session.user.id}`,
                    invoiceId: null,
                })
                .where(eq(billingRuns.invoiceId, invoiceId));
        }

        // Delete the unissued draft invoice so it does not pollute the financial ledger with artificial voided obligations (Issue A)
        await tx.delete(invoices)
            .where(eq(invoices.id, invoiceId));

        await tx.insert(auditEvents).values({
            organisationId: orgId,
            userId: session.user.id,
            eventType: 'invoice_draft_discarded',
            eventData: JSON.stringify({
                invoiceId,
                invoiceNumber: invoice.invoiceNumber,
                discardedBy: session.user.id,
            }),
        });

        return { centreId: invoice.centreId, billingConfigId: invoice.billingConfigId };
    });

    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    if (result?.centreId && result?.billingConfigId) {
        revalidatePath(`/dashboard/centres/${result.centreId}/billing`);
    }
    return { success: true };
}

/**
 * Update the service type ('childcare' | 'tuition') on an uncollected invoice.
 * Allowed only for ORG_OWNER or centre-authorised MANAGER while the invoice is
 * 'draft' or unpaid 'sent' with zero verified/pending payments. Once a payment
 * is recorded, the snapshotted service type is locked.
 */
export async function updateInvoiceServiceType(invoiceId: string, nextServiceType: ServiceType) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role;
    if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
        throw new Error('Unauthorized: Only Managers and Owners can update invoice service type');
    }

    if (!isServiceType(nextServiceType)) {
        throw new Error('Choose Childcare or Tuition as the service type');
    }

    const result = await db.transaction(async (tx) => {
        const [invoice] = await tx.select()
            .from(invoices)
            .where(and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)))
            .for('update');

        if (!invoice) throw new Error('Invoice not found');
        await assertCentreActive(invoice.centreId, orgId, tx);

        if (userRole !== 'ORG_OWNER') {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (!accessibleCentreIds.includes(invoice.centreId)) {
                throw new Error('Unauthorized: No access to this centre');
            }
        }

        if (invoice.status !== 'draft' && invoice.status !== 'sent') {
            throw new Error('Service type can only be changed on draft or unpaid issued invoices');
        }

        const activePaymentRows = await tx.select({ count: sql<number>`count(*)` })
            .from(payments)
            .where(and(
                eq(payments.invoiceId, invoiceId),
                inArray(payments.status, ['verified', 'pending']),
                isNull(payments.reversedAt),
            ));
        if (Number(activePaymentRows[0]?.count ?? 0) > 0) {
            throw new Error('Cannot change service type on an invoice with active or pending payments');
        }

        const previousServiceType = normaliseServiceType(invoice.serviceType);
        if (previousServiceType === nextServiceType) {
            return {
                unchanged: true,
                parentId: invoice.parentId,
                centreId: invoice.centreId,
                serviceType: nextServiceType,
            };
        }

        await tx.update(invoices)
            .set({ serviceType: nextServiceType, updatedAt: new Date() })
            .where(and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)));

        await tx.insert(auditEvents).values({
            organisationId: orgId,
            userId: session.user.id,
            eventType: 'invoice_service_type_updated',
            eventData: JSON.stringify({
                invoiceId,
                invoiceNumber: invoice.invoiceNumber,
                status: invoice.status,
                from: previousServiceType,
                to: nextServiceType,
            }),
        });

        return {
            unchanged: false,
            parentId: invoice.parentId,
            centreId: invoice.centreId,
            serviceType: nextServiceType,
        };
    });

    revalidatePath(`/dashboard/finance/invoices/${invoiceId}`);
    revalidatePath('/dashboard/finance');
    revalidatePath('/dashboard/finance/invoices');
    revalidatePath('/portal/billing');
    if (result.parentId) {
        revalidatePath(`/dashboard/parents/${result.parentId}`);
    }
    return { success: true, serviceType: result.serviceType, unchanged: result.unchanged };
}

/**
 * Records an immutable audit trail event when an authorised staff member opens a
 * 1-click WhatsApp invoice/receipt handoff (wa.me) for a parent.
 */
export async function recordInvoiceWhatsAppHandoff(invoiceId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) {
        return { success: false, error: 'Unauthorized' };
    }
    const orgId = session.user.organisationId;

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(userRole)) {
        return { success: false, error: 'Forbidden' };
    }

    const invoice = await db.query.invoices.findFirst({
        where: and(eq(invoices.id, invoiceId), eq(invoices.organisationId, orgId)),
        columns: {
            id: true,
            centreId: true,
            invoiceNumber: true,
            status: true,
            serviceType: true,
        },
    });

    if (!invoice) {
        return { success: false, error: 'Invoice not found' };
    }

    if (userRole !== 'ORG_OWNER') {
        const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
        if (!accessibleCentreIds.includes(invoice.centreId)) {
            return { success: false, error: 'Unauthorized: No access to this centre' };
        }
    }

    if (invoice.status === 'draft' || invoice.status === 'void') {
        return { success: false, error: 'WhatsApp handoff is only available for issued or paid invoices' };
    }

    await db.insert(auditEvents).values({
        organisationId: orgId,
        userId: session.user.id,
        eventType: 'invoice_whatsapp_handoff_opened',
        eventData: JSON.stringify({
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            status: invoice.status,
            serviceType: normaliseServiceType(invoice.serviceType),
            channel: 'whatsapp',
        }),
    });

    return { success: true };
}
