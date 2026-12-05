'use client';
/* eslint-disable @typescript-eslint/no-explicit-any */


import { useState, useEffect, useTransition } from 'react';
import { CreditCard, ArrowLeft, Download, Send, Clock, CheckCircle2, AlertCircle, AlertTriangle, CalendarClock, FileText, Trash2, Ban, Eye, Loader2, Edit2, Check, X as XIcon, MessageCircle, Phone } from 'lucide-react';
import Link from 'next/link';
import { format } from 'date-fns';
import RecordPaymentModal from './RecordPaymentModal';
import PaymentHistoryList from './PaymentHistoryList';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';

const PDFPreviewModal = dynamic(() => import('./PDFPreviewModal'), { ssr: false });
import ConfirmActionModal from './ConfirmActionModal';
import { voidInvoice, updateInvoiceDate, updateInvoiceNotes, resendInvoiceEmail, issueDraftInvoice, updateDraftInvoice, discardDraftInvoice, updateInvoiceServiceType, recordInvoiceWhatsAppHandoff } from '../actions';
import { buildWhatsAppUrl, buildInvoiceWhatsAppMessage } from '@/lib/whatsapp';
import { WhatsAppCopyActions } from '@/components/whatsapp/WhatsAppCopyActions';
import { normaliseServiceType, serviceTypeLabel, type ServiceType } from '../service-type';
import { canOfferRecordPayment, parseStoredDecimalToPence } from '../domain/payment-eligibility';
import { formatInvoicePeriod, formatPaidDate } from '../domain/invoice-display';
import {
    COLLECTION_STAGE_STYLES,
    evaluateInvoiceCollectionState,
    toLondonBusinessDate,
    type InvoiceCollectionStage,
} from '../domain/invoice-collection-state';
import IssueInvoiceConfirmation from './IssueInvoiceConfirmation';
import type { InvoiceEmailStatus } from '../invoice-email-status';
import { useToast } from '@/components/ui/ToastProvider';

interface InvoiceDetailsClientProps {
    invoice: any;
    organisationName: string;
    userRole?: string;
}

export default function InvoiceDetailsClient({ invoice, organisationName, userRole }: InvoiceDetailsClientProps) {
    const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
    const [previewType, setPreviewType] = useState<'invoice' | 'receipt' | null>(null);
    const [downloadingDoc, setDownloadingDoc] = useState<'invoice' | 'receipt' | null>(null);
    const [isClient, setIsClient] = useState(false);
    const [confirmAction, setConfirmAction] = useState<'void' | null>(null);
    const [isPending, startTransition] = useTransition();
    const [isEditingDate, setIsEditingDate] = useState(false);
    const [newDateValue, setNewDateValue] = useState(invoice.invoiceDate ? new Date(invoice.invoiceDate).toISOString().split('T')[0] : '');
    const [isUpdatingDate, setIsUpdatingDate] = useState(false);
    const [isSendingEmail, setIsSendingEmail] = useState(false);
    const router = useRouter();
    const { toast } = useToast();

    const [isIssuingDraft, setIsIssuingDraft] = useState(false);
    const [confirmIssue, setConfirmIssue] = useState(false);
    const [emailStatus, setEmailStatus] = useState<InvoiceEmailStatus | null>(invoice.emailStatus || null);
    const [isDiscardingDraft, setIsDiscardingDraft] = useState(false);
    const [isDiscardConfirmOpen, setIsDiscardConfirmOpen] = useState(false);
    const [isEditingAmount, setIsEditingAmount] = useState(false);
    const [newAmountValue, setNewAmountValue] = useState(Number(invoice.amount).toFixed(2));
    const [isUpdatingAmount, setIsUpdatingAmount] = useState(false);
    const [isEditingDueDate, setIsEditingDueDate] = useState(false);
    const [newDueDateValue, setNewDueDateValue] = useState(invoice.dueDate ? new Date(invoice.dueDate).toISOString().split('T')[0] : '');
    const [isUpdatingDueDate, setIsUpdatingDueDate] = useState(false);
    const [isUpdatingServiceType, setIsUpdatingServiceType] = useState(false);

    const resolvedServiceType = normaliseServiceType(invoice.serviceType);
    const hasActiveOrPendingPayment = Boolean(
        invoice.payments?.some((p: any) => (p.status === 'verified' || p.status === 'pending') && !p.reversedAt)
    );
    const canSwitchServiceType =
        (userRole === 'ORG_OWNER' || userRole === 'MANAGER') &&
        (invoice.status === 'draft' || (invoice.status === 'sent' && !hasActiveOrPendingPayment));

    const handleToggleServiceType = async () => {
        const nextType: ServiceType = resolvedServiceType === 'tuition' ? 'childcare' : 'tuition';
        setIsUpdatingServiceType(true);
        try {
            await updateInvoiceServiceType(invoice.id, nextType);
            toast({
                title: `Switched to ${serviceTypeLabel(nextType)}`,
                message: `Invoice and receipt templates now use ${serviceTypeLabel(nextType)} wording.`,
                variant: 'success',
            });
            router.refresh();
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({
                title: 'Could not update service type',
                message: message || 'Failed to update service type',
                variant: 'error',
            });
        } finally {
            setIsUpdatingServiceType(false);
        }
    };

    useEffect(() => { setEmailStatus(invoice.emailStatus || null); }, [invoice.emailStatus]);

    const handleIssueDraft = async () => {
        setIsIssuingDraft(true);
        try {
            const result = await issueDraftInvoice(invoice.id);
            if (result.emailStatus) setEmailStatus(result.emailStatus);
            setConfirmIssue(false);
            toast({ title: result.alreadyIssued ? 'Invoice was already issued' : 'Invoice issued', message: 'No email was sent by this action. Use Send invoice by email when you are ready.', variant: 'success' });
            router.refresh();
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'Could not confirm issuance', message: `${message || 'Request interrupted'}. Refresh and check invoice status before trying again.`, variant: 'error' });
        } finally {
            setIsIssuingDraft(false);
        }
    };

    const handleDiscardDraft = async () => {
        setIsDiscardingDraft(true);
        try {
            await discardDraftInvoice(invoice.id);
            setIsDiscardConfirmOpen(false);
            toast({ title: 'Draft discarded', message: 'Draft invoice has been discarded.', variant: 'success' });
            router.push('/dashboard/finance');
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'Discard failed', message: message || 'Failed to discard draft invoice', variant: 'error' });
            setIsDiscardingDraft(false);
        }
    };

    const handleSaveAmount = async () => {
        const parsed = Number(newAmountValue);
        if (isNaN(parsed) || parsed < 0) {
            toast({ title: 'Invalid amount', message: 'Please enter a valid amount', variant: 'error' });
            return;
        }
        setIsUpdatingAmount(true);
        try {
            await updateDraftInvoice(invoice.id, { amount: newAmountValue });
            setIsEditingAmount(false);
            router.refresh();
            toast({ title: 'Amount updated', message: 'Invoice amount updated.', variant: 'success' });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'Update failed', message: message || 'Failed to update amount', variant: 'error' });
        } finally {
            setIsUpdatingAmount(false);
        }
    };

    const handleSaveDueDate = async () => {
        if (!newDueDateValue) return;
        setIsUpdatingDueDate(true);
        try {
            await updateDraftInvoice(invoice.id, { dueDate: new Date(newDueDateValue) });
            setIsEditingDueDate(false);
            router.refresh();
            toast({ title: 'Due date updated', message: 'Invoice due date updated.', variant: 'success' });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'Update failed', message: message || 'Failed to update due date', variant: 'error' });
        } finally {
            setIsUpdatingDueDate(false);
        }
    };

    const handleSaveDate = async () => {
        if (!newDateValue) return;
        setIsUpdatingDate(true);
        try {
            await updateInvoiceDate(invoice.id, new Date(newDateValue));
            setIsEditingDate(false);
            router.refresh();
            toast({ title: 'Date updated', message: 'Invoice issue date updated.', variant: 'success' });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'Update failed', message: message || 'Failed to update date', variant: 'error' });
        } finally {
            setIsUpdatingDate(false);
        }
    };

    const getCleanNotes = (rawNotes: string | null) => {
        if (!rawNotes) return '';
        const n = rawNotes.trim();
        if (n.startsWith('Monthly tuition') || n.startsWith('After School Club Childcare Services')) {
            return '';
        }
        return n;
    };

    const [isEditingNotes, setIsEditingNotes] = useState(false);
    const [notesValue, setNotesValue] = useState(getCleanNotes(invoice.notes));
    const [isUpdatingNotes, setIsUpdatingNotes] = useState(false);

    const handleSaveNotes = async () => {
        setIsUpdatingNotes(true);
        try {
            await updateInvoiceNotes(invoice.id, notesValue || null);
            setIsEditingNotes(false);
            router.refresh();
            toast({ title: 'Notes saved', message: 'Invoice notes updated.', variant: 'success' });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'Update failed', message: message || 'Failed to update notes', variant: 'error' });
        } finally {
            setIsUpdatingNotes(false);
        }
    };

    useEffect(() => {
        setIsClient(true);
    }, []);

    const handleDownloadPdf = async (docType: 'invoice' | 'receipt') => {
        if (downloadingDoc) return;
        setDownloadingDoc(docType);
        try {
            const [{ pdf }, templateMod] = await Promise.all([
                import('@react-pdf/renderer'),
                docType === 'invoice' ? import('./InvoiceTemplate') : import('./ReceiptTemplate'),
            ]);
            const docElement =
                docType === 'invoice' && 'InvoiceTemplate' in templateMod ? (
                    <templateMod.InvoiceTemplate invoice={invoice} organisationName={organisationName} />
                ) : 'ReceiptTemplate' in templateMod ? (
                    <templateMod.ReceiptTemplate invoice={invoice} organisationName={organisationName} />
                ) : null;
            if (!docElement) throw new Error('PDF template unavailable');
            const blob = await pdf(docElement).toBlob();
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = docType === 'invoice' ? `Invoice-${invoice.invoiceNumber}.pdf` : `Receipt-${invoice.invoiceNumber}.pdf`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            toast({ title: 'PDF download failed', message: message || 'Unable to prepare PDF', variant: 'error' });
        } finally {
            setDownloadingDoc(null);
        }
    };

    const totalPaid = invoice.payments.reduce((sum: number, p: any) => (p.status === 'verified' && !p.reversedAt) ? sum + Number(p.amount) : sum, 0);
    const remainingBalance = Number(invoice.amount) - totalPaid;
    const collectionState = evaluateInvoiceCollectionState(invoice, toLondonBusinessDate(), { strictPayments: false });
    const paidDate = collectionState.stage === 'paid' ? formatPaidDate(invoice.payments) : null;
    const rawParentForContact = invoice.parent || (invoice.child && invoice.child.parent);
    const activeParentForContact =
        rawParentForContact && !rawParentForContact.deletedAt ? rawParentForContact : null;
    const isPaidForWhatsApp = collectionState.stage === 'paid' || invoice.status === 'paid';
    const whatsAppAmountFormatted = isPaidForWhatsApp
        ? Number(invoice.amount).toFixed(2)
        : Math.max(0, remainingBalance).toFixed(2);
    const invoiceWhatsAppMessage =
        invoice.status !== 'draft' && invoice.status !== 'void' && activeParentForContact
            ? buildInvoiceWhatsAppMessage({
                      parentFirstName: activeParentForContact.firstName,
                      invoiceNumber: invoice.invoiceNumber,
                      amountFormatted: whatsAppAmountFormatted,
                      dueDateFormatted: invoice.dueDate ? format(new Date(invoice.dueDate), 'dd/MM/yyyy') : null,
                      periodFormatted:
                          invoice.billingPeriodStart && invoice.billingPeriodEnd
                              ? formatInvoicePeriod(invoice.billingPeriodStart, invoice.billingPeriodEnd)
                              : null,
                      serviceType: resolvedServiceType,
                      isPaid: isPaidForWhatsApp,
                      organisationName,
                  })
            : null;
    const invoiceWhatsAppUrl =
        invoiceWhatsAppMessage && activeParentForContact
            ? buildWhatsAppUrl(activeParentForContact.phone, invoiceWhatsAppMessage)
            : null;
    const invoiceCopyRecipient = activeParentForContact
        ? [activeParentForContact.firstName, activeParentForContact.lastName].filter(Boolean).join(' ')
        : null;

    const renderCollectionIcon = (stage: InvoiceCollectionStage) => {
        switch (stage) {
            case 'paid':
                return <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />;
            case 'upcoming':
                return <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />;
            case 'in_period':
                return <Clock className="w-3.5 h-3.5" aria-hidden="true" />;
            case 'overdue':
            case 'needs_checking':
                return <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />;
            case 'draft':
                return <FileText className="w-3.5 h-3.5" aria-hidden="true" />;
            case 'void':
                return <Ban className="w-3.5 h-3.5" aria-hidden="true" />;
        }
    };

    const getStatusBadge = () => (
        <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${COLLECTION_STAGE_STYLES[collectionState.stage].badge}`}>
            {renderCollectionIcon(collectionState.stage)}
            {collectionState.staffBadgeLabel}
        </span>
    );

    return (
        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
            {/* Navigation & Actions */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <Link
                    href="/dashboard/finance"
                    className="flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors font-bold group"
                >
                    <div className="w-8 h-8 rounded-lg bg-secondary/60 flex items-center justify-center group-hover:bg-accent-soft group-hover:text-accent transition-all">
                        <ArrowLeft className="w-4 h-4" />
                    </div>
                    Back to Ledger
                </Link>
                <div className="flex items-end gap-3">
                    {isClient ? (
                        <div className="flex items-end gap-3">
                            {/* Invoice Buttons */}
                            <div className="flex flex-col items-center gap-1">
                                <span className="text-xs font-semibold text-muted-foreground">Invoice</span>
                                <div className="flex items-center rounded-xl overflow-hidden border border-border">
                                    <button
                                        onClick={() => setPreviewType('invoice')}
                                        className="flex items-center gap-2 px-3 py-2 bg-card text-xs font-bold text-foreground hover:bg-secondary/80 transition-all border-r border-border"
                                    >
                                        <Eye className="w-3.5 h-3.5" /> Preview
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleDownloadPdf('invoice')}
                                        disabled={downloadingDoc === 'invoice'}
                                        className="flex items-center gap-2 px-3 py-2 bg-card text-xs font-bold text-foreground hover:bg-secondary/80 transition-all disabled:opacity-50"
                                    >
                                        <Download className="w-3.5 h-3.5 text-accent" />
                                        {downloadingDoc === 'invoice' ? '...' : 'PDF'}
                                    </button>
                                </div>
                            </div>

                            {/* Receipt Buttons */}
                            {invoice.payments.length > 0 && (
                                <div className="flex flex-col items-center gap-1">
                                    <span className="text-xs font-semibold text-accent">Receipt</span>
                                    <div className="flex items-center rounded-xl overflow-hidden border border-emerald-500/20">
                                        <button
                                            onClick={() => setPreviewType('receipt')}
                                            className="flex items-center gap-2 px-3 py-2 bg-card text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 hover:bg-emerald-500/10 transition-all border-r border-emerald-500/10"
                                        >
                                            <Eye className="w-3.5 h-3.5" /> Receipt
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleDownloadPdf('receipt')}
                                            disabled={downloadingDoc === 'receipt'}
                                            className="flex items-center gap-2 px-3 py-2 bg-card text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 hover:bg-emerald-500/10 transition-all disabled:opacity-50"
                                        >
                                            <Download className="w-3.5 h-3.5" />
                                            {downloadingDoc === 'receipt' ? '...' : 'PDF'}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center gap-1">
                            <span className="text-xs font-semibold text-muted-foreground">Invoice</span>
                            <div className="flex items-center gap-2 px-4 py-2 bg-card border border-border rounded-xl text-sm font-bold text-muted-foreground opacity-50">
                                <Download className="w-4 h-4" /> Loading...
                            </div>
                        </div>
                    )}
                    {/* Draft Actions vs Issued Actions */}
                    {invoice.status === 'draft' ? (
                        <>
                            <button
                                type="button"
                                disabled={isPending || isIssuingDraft || Number(invoice.amount) <= 0}
                                onClick={() => setConfirmIssue(true)}
                                className="flex items-center gap-2 px-6 py-2.5 bg-accent rounded-xl text-sm font-semibold text-on-accent hover:opacity-90 transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                title={Number(invoice.amount) <= 0 ? "Amount must be greater than £0.00 to issue" : "Issue invoice without emailing"}
                            >
                                {isIssuingDraft ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                Issue Invoice
                            </button>
                            <button
                                type="button"
                                disabled={isPending || isDiscardingDraft}
                                onClick={() => setIsDiscardConfirmOpen(true)}
                                className="flex items-center gap-2 px-5 py-2.5 bg-destructive/10 border border-destructive/20 rounded-xl text-sm font-semibold text-destructive hover:bg-destructive/20 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {isDiscardingDraft ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                                Discard Draft
                            </button>
                        </>
                    ) : (
                        <>
                            {canOfferRecordPayment({ status: invoice.status, remainingBalancePence: parseStoredDecimalToPence(remainingBalance), userRole }) && (
                                <button
                                    disabled={isPending}
                                    type="button"
                                    onClick={() => setIsPaymentModalOpen(true)}
                                    className="flex items-center gap-2 px-6 py-2.5 bg-accent text-on-accent hover:bg-accent-hover rounded-xl text-sm font-bold transition-all shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    <CreditCard className="w-4 h-4" /> Record Payment
                                </button>
                            )}
                            {/* Send to Parent button */}
                            {invoice.status !== 'paid' && invoice.status !== 'void' && (
                                <button
                                    type="button"
                                    disabled={isPending || isSendingEmail}
                                    onClick={async () => {
                                        setIsSendingEmail(true);
                                        try {
                                            const result = await resendInvoiceEmail(invoice.id);
                                            if (result.emailStatus) setEmailStatus(result.emailStatus);
                                            router.refresh();
                                            if (result.success) {
                                                toast({ title: 'Email accepted', message: 'Accepted by the sending service; inbox delivery is not confirmed.', variant: 'success' });
                                            } else {
                                                toast({ title: 'Email outcome not confirmed', message: result.error || 'Refresh and check status before retrying.', variant: 'error' });
                                            }
                                        } catch {
                                            setEmailStatus({ status: 'unknown', attemptedAt: new Date().toISOString() });
                                            toast({ title: 'Email outcome not confirmed', message: 'The response was interrupted. Refresh and check status before retrying; the email may have been accepted.', variant: 'error' });
                                        } finally {
                                            setIsSendingEmail(false);
                                        }
                                    }}
                                    className="flex items-center gap-2 px-5 py-2.5 bg-secondary hover:bg-secondary/80 border border-border rounded-xl text-sm font-semibold text-foreground transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isSendingEmail ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                    {isSendingEmail ? 'Sending…' : 'Send invoice by email'}
                                </button>
                            )}
                            {invoiceWhatsAppUrl && (
                                <>
                                <WhatsAppCopyActions phone={activeParentForContact?.phone} message={invoiceWhatsAppMessage} recipientName={invoiceCopyRecipient} variant="button" onMessageCopied={() => { void recordInvoiceWhatsAppHandoff(invoice.id).catch(() => {}); }} />
                                <a
                                    href={invoiceWhatsAppUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => {
                                        void recordInvoiceWhatsAppHandoff(invoice.id).catch(() => {});
                                    }}
                                    className="flex items-center gap-2 px-5 py-2.5 bg-accent-soft border border-accent/25 rounded-xl text-sm font-semibold text-accent hover:bg-accent-soft/80 transition-all"
                                >
                                    <MessageCircle className="w-4 h-4" aria-hidden="true" />
                                    {collectionState.stage === 'paid' || invoice.status === 'paid' ? 'Send receipt via WhatsApp' : 'Send via WhatsApp'}
                                </a>
                                </>
                            )}
                            {userRole === 'ORG_OWNER' && invoice.status !== 'void' && (
                                <button
                                    type="button"
                                    disabled={isPending}
                                    onClick={() => setConfirmAction('void')}
                                    className="flex items-center gap-2 px-5 py-2.5 bg-secondary hover:bg-secondary/80 border border-border rounded-xl text-sm font-semibold text-destructive hover:bg-destructive/10 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    <Ban className="w-4 h-4" /> Void
                                </button>
                            )}
                        </>
                    )}
                </div>
            </div>

            {/* Zero-amount Draft Warning Banner */}
            {invoice.status === 'draft' && Number(invoice.amount) <= 0 && (
                <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-amber-800 dark:text-amber-300 flex-shrink-0 mt-0.5" />
                    <div className="text-sm">
                        <p className="font-bold text-amber-800 dark:text-amber-300">Action Required: Draft Invoice Amount is £0.00</p>
                        <p className="text-muted-foreground mt-0.5">
                            This draft invoice cannot be issued with a zero amount. Click the edit icon next to the amount to specify the tuition fee.
                        </p>
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                {/* Main Details */}
                <div className="min-w-0 lg:col-span-2 space-y-8">
                    {/* Invoice Card */}
                    <div className="bg-card border border-border rounded-xl p-8 md:p-12 relative overflow-hidden">
                        <div className="absolute top-0 right-0 w-64 h-64 bg-accent/5 rounded-full blur-[100px] -mr-32 -mt-32" />

                        <div className="relative flex flex-col md:flex-row justify-between gap-8 mb-12">
                            <div>
                                <div className="text-accent font-semibold text-xs mb-1">Invoice Details</div>
                                <h1 className="text-4xl font-black text-foreground tracking-tight mb-2">{invoice.invoiceNumber}</h1>
                                <div className="flex flex-wrap items-center gap-2">
                                    {getStatusBadge()}
                                    {invoice.status === 'sent' && (
                                        <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-secondary text-muted-foreground border border-border rounded-full text-xs font-bold">
                                            <Send className="w-3.5 h-3.5" aria-hidden="true" /> ISSUED
                                        </span>
                                    )}
                                    {paidDate && (
                                        <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 border border-emerald-500/25 rounded-full text-xs font-semibold">
                                            Paid {paidDate}
                                        </span>
                                    )}
                                    {invoice.centre?.name && (
                                        <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-accent-soft text-accent rounded-full text-xs font-bold ring-1 ring-accent/20">
                                            {invoice.centre.name}
                                            {invoice.centre.archivedAt ? ' (Archived)' : ''}
                                        </span>
                                    )}
                                    <span
                                        data-testid="invoice-service-type-badge"
                                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                                            resolvedServiceType === 'tuition'
                                                ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25'
                                                : 'bg-secondary text-muted-foreground border-border'
                                        }`}
                                    >
                                        {serviceTypeLabel(resolvedServiceType)} Services
                                    </span>
                                    {canSwitchServiceType && (
                                        <button
                                            type="button"
                                            onClick={handleToggleServiceType}
                                            disabled={isUpdatingServiceType}
                                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-secondary/80 hover:bg-secondary text-accent border border-accent/25 transition-colors disabled:opacity-50"
                                        >
                                            {isUpdatingServiceType && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                                            Switch to {resolvedServiceType === 'tuition' ? 'Childcare' : 'Tuition'}
                                        </button>
                                    )}
                                </div>
                            </div>
                            <div className="text-right flex flex-col items-end">
                                <div className="text-muted-foreground font-semibold text-xs mb-1">Total Amount</div>
                                {invoice.status === 'draft' && isEditingAmount ? (
                                    <div className="flex items-center gap-2 mt-1">
                                        <div className="relative">
                                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">£</span>
                                            <input
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                value={newAmountValue}
                                                disabled={isUpdatingAmount}
                                                onChange={(e) => setNewAmountValue(e.target.value)}
                                                className="bg-secondary/40 border border-border rounded-xl pl-7 pr-3 py-1.5 text-lg text-foreground font-bold focus:outline-none focus:ring-1 focus:ring-accent w-32"
                                            />
                                        </div>
                                        <button
                                            onClick={handleSaveAmount}
                                            disabled={isUpdatingAmount}
                                            aria-label="Save amount"
                                            className="p-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg transition-colors"
                                        >
                                            <Check className="w-4 h-4" />
                                        </button>
                                        <button
                                            onClick={() => {
                                                setIsEditingAmount(false);
                                                setNewAmountValue(Number(invoice.amount).toFixed(2));
                                            }}
                                            disabled={isUpdatingAmount}
                                            aria-label="Cancel amount edit"
                                            className="p-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 rounded-lg transition-colors"
                                        >
                                            <XIcon className="w-4 h-4" />
                                        </button>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2 group/amt">
                                        <div className="text-5xl font-black text-foreground tabular-nums">£{Number(invoice.amount).toFixed(2)}</div>
                                        {invoice.status === 'draft' && (
                                            <button
                                                onClick={() => setIsEditingAmount(true)}
                                                aria-label="Edit amount"
                                                className="opacity-80 hover:opacity-100 p-1.5 hover:bg-secondary rounded-lg transition-all text-muted-foreground hover:text-foreground"
                                                title="Edit Amount"
                                            >
                                                <Edit2 className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 mb-12 border-y border-border py-10">
                            <div>
                                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1 flex items-center gap-1">
                                    Issue Date
                                </p>
                                {invoice.status === 'draft' && isEditingDate ? (
                                    <div className="flex items-center gap-2 mt-1">
                                        <input
                                            type="date"
                                            value={newDateValue}
                                            disabled={isUpdatingDate}
                                            onChange={(e) => setNewDateValue(e.target.value)}
                                            className="bg-secondary/40 border border-border rounded-xl px-3 py-1.5 text-xs text-foreground font-bold focus:outline-none focus:ring-1 focus:ring-accent w-32"
                                        />
                                        <button
                                            onClick={handleSaveDate}
                                            disabled={isUpdatingDate}
                                            aria-label="Save issue date"
                                            className="p-1 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg transition-colors"
                                        >
                                            <Check className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                            onClick={() => {
                                                setIsEditingDate(false);
                                                setNewDateValue(invoice.invoiceDate ? new Date(invoice.invoiceDate).toISOString().split('T')[0] : '');
                                            }}
                                            disabled={isUpdatingDate}
                                            aria-label="Cancel issue date edit"
                                            className="p-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 rounded-lg transition-colors"
                                        >
                                            <XIcon className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2 mt-1 group/date">
                                        <p className="text-sm font-bold text-foreground">
                                            {invoice.invoiceDate ? format(new Date(invoice.invoiceDate), 'dd/MM/yyyy') : '-'}
                                        </p>
                                        {invoice.status === 'draft' && (
                                            <button
                                                onClick={() => setIsEditingDate(true)}
                                                aria-label="Edit issue date"
                                                className="opacity-80 hover:opacity-100 p-1 hover:bg-secondary rounded-lg transition-all text-muted-foreground hover:text-foreground"
                                                title="Edit Issue Date"
                                            >
                                                <Edit2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                            <div>
                                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1 flex items-center gap-1">Due Date</p>
                                {invoice.status === 'draft' && isEditingDueDate ? (
                                    <div className="flex items-center gap-2 mt-1">
                                        <input
                                            type="date"
                                            value={newDueDateValue}
                                            disabled={isUpdatingDueDate}
                                            onChange={(e) => setNewDueDateValue(e.target.value)}
                                            className="bg-secondary/40 border border-border rounded-xl px-3 py-1.5 text-xs text-foreground font-bold focus:outline-none focus:ring-1 focus:ring-accent w-32"
                                        />
                                        <button
                                            onClick={handleSaveDueDate}
                                            disabled={isUpdatingDueDate}
                                            aria-label="Save due date"
                                            className="p-1 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg transition-colors"
                                        >
                                            <Check className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                            onClick={() => {
                                                setIsEditingDueDate(false);
                                                setNewDueDateValue(invoice.dueDate ? new Date(invoice.dueDate).toISOString().split('T')[0] : '');
                                            }}
                                            disabled={isUpdatingDueDate}
                                            aria-label="Cancel due date edit"
                                            className="p-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 rounded-lg transition-colors"
                                        >
                                            <XIcon className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ) : (
                                    <div className="flex items-center gap-2 mt-1 group/due">
                                        <p className="text-sm font-bold text-foreground">{format(new Date(invoice.dueDate), 'dd/MM/yyyy')}</p>
                                        {invoice.status === 'draft' && (
                                            <button
                                                onClick={() => setIsEditingDueDate(true)}
                                                aria-label="Edit due date"
                                                className="opacity-80 hover:opacity-100 p-1 hover:bg-secondary rounded-lg transition-all text-muted-foreground hover:text-foreground"
                                                title="Edit Due Date"
                                            >
                                                <Edit2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                            <div className="col-span-2">
                                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1">Assessment Period</p>
                                <p className="text-sm font-bold text-foreground">
                                    {invoice.billingPeriodStart && invoice.billingPeriodEnd
                                        ? formatInvoicePeriod(invoice.billingPeriodStart, invoice.billingPeriodEnd)
                                        : '-'}
                                </p>
                            </div>
                        </div>

                        <div className="flex flex-col md:flex-row gap-8">
                                <div className="flex-1 space-y-8">
                                <div className="space-y-4">
                                    <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Billed To</h3>
                                    <div className="glassmorphic-card rounded-3xl p-6 space-y-2">
                                        {(() => {
                                            const activeParent = invoice.parent || (invoice.child && invoice.child.parent);
                                            const pId = invoice.parentId || activeParent?.id;
                                            if (!activeParent && !pId) return <div className="text-sm font-medium text-muted-foreground">No parent linked</div>;
                                            return (
                                                <>
                                                    {pId ? (
                                                        <Link href={`/dashboard/parents/${pId}`} className="text-lg font-black text-accent hover:underline block">
                                                            {activeParent?.firstName} {activeParent?.lastName}
                                                        </Link>
                                                    ) : (
                                                        <div className="text-lg font-black text-foreground">
                                                            {activeParent?.firstName} {activeParent?.lastName}
                                                        </div>
                                                    )}
                                                    {activeParent?.email && (
                                                        <div className="text-sm font-medium text-muted-foreground pt-1">
                                                            {activeParent.email}
                                                        </div>
                                                    )}
                                                    {activeParent?.phone && (
                                                        <div className="flex flex-wrap items-center gap-3 text-sm font-medium text-muted-foreground pt-0.5">
                                                            <a href={`tel:${activeParent.phone}`} className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors">
                                                                <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                                                                {activeParent.phone}
                                                            </a>
                                                            {invoiceWhatsAppUrl && (
                                                                <>
                                                                <WhatsAppCopyActions phone={activeParentForContact?.phone} message={invoiceWhatsAppMessage} recipientName={invoiceCopyRecipient} variant="text" onMessageCopied={() => { void recordInvoiceWhatsAppHandoff(invoice.id).catch(() => {}); }} />
                                                                <a
                                                                    href={invoiceWhatsAppUrl}
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    onClick={() => {
                                                                        void recordInvoiceWhatsAppHandoff(invoice.id).catch(() => {});
                                                                    }}
                                                                    className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:underline"
                                                                >
                                                                    <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                                                    WhatsApp
                                                                </a>
                                                                </>
                                                            )}
                                                        </div>
                                                    )}
                                                </>
                                            );
                                        })()}
                                    </div>
                                </div>
                                <div className="space-y-4">
                                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Student Information</h3>
                                <div className="bg-secondary/60 rounded-3xl p-6 border border-border space-y-2">
                                    {(() => {
                                        // Prefer coveredChildrenJson (multi-child support), fall back to single child
                                        const covered = invoice.coveredChildrenJson;
                                        const names: { id: string | null; name: string }[] =
                                            covered && Array.isArray(covered) && covered.length > 0
                                                ? covered.map((c: any) => ({ id: c.id || null, name: c.name || `${c.firstName || ''} ${c.lastName || ''}`.trim() }))
                                                : invoice.child
                                                    ? [{ id: invoice.child.id, name: `${invoice.child.firstName} ${invoice.child.lastName}` }]
                                                    : invoice.childDisplayName
                                                        ? [{ id: null, name: invoice.childDisplayName }]
                                                        : [];

                                        if (names.length === 0) {
                                            return <div className="text-lg font-black text-foreground">Family Invoice</div>;
                                        }
                                        return names.map((c, i) => (
                                            c.id ? (
                                                <Link key={i} href={`/dashboard/students/${c.id}`} className="flex items-center gap-2 group/child">
                                                    <div className="text-sm font-black text-foreground group-hover/child:text-accent transition-colors">{c.name}</div>
                                                </Link>
                                            ) : (
                                                <div key={i} className="text-sm font-black text-foreground">{c.name}</div>
                                            )
                                        ));
                                    })()}
                                    <div className="text-sm font-medium text-muted-foreground pt-1">{invoice.centre?.name}</div>
                                    {resolvedServiceType !== 'tuition' && invoice.centre?.ofstedId && (
                                        <div className="text-[10px] font-semibold uppercase tracking-wider text-primary/80 mt-2">
                                            Ofsted Reg No: {invoice.centre.ofstedId}
                                        </div>
                                    )}
                                </div>
                            </div>
                                </div>{/* end flex-1 space-y-8 (Billed To + Student Info column) */}
                            <div className="flex-1 space-y-4">
                                <div className="flex items-center justify-between">
                                    <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Notes</h3>
                                    {!isEditingNotes && (
                                        <button
                                            onClick={() => setIsEditingNotes(true)}
                                            className="text-xs font-semibold text-accent hover:underline flex items-center gap-1"
                                        >
                                            <Edit2 className="w-3 h-3" /> Edit Note
                                        </button>
                                    )}
                                </div>
                                <div className="bg-secondary/60 rounded-3xl p-6 border border-border min-h-[100px] relative">
                                    {isEditingNotes ? (
                                        <div className="space-y-4">
                                            <textarea
                                                value={notesValue}
                                                disabled={isUpdatingNotes}
                                                onChange={(e) => setNotesValue(e.target.value)}
                                                rows={3}
                                                className="w-full bg-secondary/40 border border-border rounded-2xl p-4 text-sm text-foreground font-medium focus:outline-none focus:ring-1 focus:ring-accent scrollbar-hide"
                                                placeholder="Add custom notes visible on the PDF..."
                                            />
                                            <div className="flex items-center justify-end gap-2">
                                                <button
                                                    onClick={() => {
                                                        setIsEditingNotes(false);
                                                        setNotesValue(getCleanNotes(invoice.notes));
                                                    }}
                                                    disabled={isUpdatingNotes}
                                                    className="px-4 py-2 bg-secondary text-muted-foreground rounded-xl text-xs font-bold hover:text-foreground transition-all"
                                                >
                                                    Cancel
                                                </button>
                                                <button
                                                    onClick={handleSaveNotes}
                                                    disabled={isUpdatingNotes}
                                                    className="px-4 py-2 bg-accent rounded-xl text-xs font-bold hover:bg-accent-hover transition-all text-on-accent shadow-xs flex items-center gap-1.5"
                                                >
                                                    {isUpdatingNotes ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <><Check className="w-3.5 h-3.5" /> Save</>}
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <p className="text-sm text-muted-foreground leading-relaxed whitespace-pre-wrap">
                                            {getCleanNotes(invoice.notes) || 'No notes provided for this invoice.'}
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>

                    {invoice.status !== 'draft' && <section aria-label="Invoice email status" className="rounded-xl border border-border bg-card p-4 text-sm">
                        <h3 className="font-semibold">Invoice email status</h3>
                        <p role="status" className="mt-1">{emailStatus?.status === 'not_requested' ? 'Not sent — sending has not been requested.' : emailStatus?.status === 'accepted' ? 'Accepted by email service — inbox delivery not confirmed.' : emailStatus?.status === 'failed' ? 'Email was not sent because the sending service is not configured. The invoice remains issued.' : emailStatus?.status === 'no_address' ? 'Not sent — no parent email address recorded.' : emailStatus?.status === 'sending' ? 'Sending attempt recorded — outcome not confirmed. Check before retrying.' : 'Email outcome not confirmed. Check communication history before retrying.'}</p>
                        {emailStatus?.attemptedAt && <p className="mt-1 text-muted-foreground">Last attempt: {new Date(emailStatus.attemptedAt).toLocaleString('en-GB', { timeZone: 'Europe/London' })} (UK time)</p>}
                        <p className="mt-2 text-muted-foreground">Use Send invoice by email for a deliberate sending attempt, or download the PDF to share manually. Sending again does not create another invoice.</p>
                    </section>}

                    {/* Payment History Section */}
                    <div className="space-y-4">
                        <h3 className="text-xl font-bold text-foreground px-2">Payment Reconciliation Ledger</h3>
                        <PaymentHistoryList
                            payments={invoice.payments}
                            canSendReceipt={invoice.status !== 'void' && invoice.status !== 'draft' && (userRole === 'ORG_OWNER' || userRole === 'MANAGER')}
                            receiptRecipient={invoice.parent?.email || invoice.child?.parent?.email || ''}
                            canCorrect={invoice.status!=='void'&&(userRole==='ORG_OWNER'||userRole==='MANAGER')}
                            canReverse={userRole === 'ORG_OWNER' || userRole === 'MANAGER'}
                            onPaymentReversed={() => router.refresh()}
                            onPreviewReceipt={() => setPreviewType('receipt')}
                        />
                    </div>
                </div>

                {/* Sidebar Summary */}
                <div className="space-y-6">
                    <div className="bg-secondary/80 border border-border rounded-xl p-6 sm:p-8 shadow-sm relative overflow-hidden">

                        <h3 className="text-xl font-black text-foreground mb-8">Summary</h3>

                        <div className="space-y-6">
                            <div className="flex justify-between items-center text-sm font-bold">
                                <span className="text-muted-foreground">Total Billed</span>
                                <span className="text-foreground font-semibold tabular-nums">£{Number(invoice.amount).toFixed(2)}</span>
                            </div>
                            <div className="flex justify-between items-center text-sm font-bold">
                                <span className="text-muted-foreground">Total Paid</span>
                                <span className="text-accent font-semibold tabular-nums">£{totalPaid.toFixed(2)}</span>
                            </div>
                            <div className="h-px bg-border/30 my-6" />
                            <div className="flex justify-between items-end">
                                <div>
                                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1">Balance Remaining</p>
                                    <h4 className={`text-3xl font-black tabular-nums ${remainingBalance <= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-foreground'}`}>
                                        £{remainingBalance <= 0 ? '0.00' : remainingBalance.toFixed(2)}
                                    </h4>
                                </div>
                                {remainingBalance <= 0 && (
                                    <div className="w-10 h-10 rounded-full bg-emerald-500/20 flex items-center justify-center border border-emerald-500/30">
                                        <CheckCircle2 className="w-6 h-6 text-emerald-700 dark:text-emerald-400" />
                                    </div>
                                )}
                            </div>
                        </div>

                        {totalPaid > Number(invoice.amount) && (
                            <div className="mt-6 flex items-start gap-3 p-4 bg-amber-500/10 rounded-xl border border-amber-500/20">
                                <AlertCircle className="w-5 h-5 text-amber-800 dark:text-amber-300 flex-shrink-0 mt-0.5" />
                                <div>
                                    <p className="text-sm font-bold text-amber-800 dark:text-amber-300">Overpayment Warning</p>
                                    <p className="text-sm text-amber-800 dark:text-amber-300">
                                        This invoice is overpaid by <span className="tabular-nums">£{(totalPaid - Number(invoice.amount)).toFixed(2)}</span>.
                                        Review payment entries and reverse any mistaken payments.
                                    </p>
                                </div>
                            </div>
                        )}

                        {canOfferRecordPayment({ status: invoice.status, remainingBalancePence: parseStoredDecimalToPence(remainingBalance), userRole }) && (
                            <button
                                disabled={isPending}
                                type="button"
                                onClick={() => setIsPaymentModalOpen(true)}
                                className="w-full mt-10 py-3.5 bg-accent hover:bg-accent-hover rounded-xl text-sm font-bold text-on-accent transition-all shadow-xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                                Record Received Payment
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* Modals */}
            {isPaymentModalOpen && (
                <RecordPaymentModal
                    invoiceId={invoice.id}
                    invoiceNumber={invoice.invoiceNumber}
                    remainingBalance={remainingBalance}
                    invoiceTotal={Number(invoice.amount)}
                    billingContext={invoice.parent ? { parentId: invoice.parent.id, familyName: `${invoice.parent.firstName} ${invoice.parent.lastName}`, period: formatInvoicePeriod(invoice.billingPeriodStart, invoice.billingPeriodEnd) } : undefined}
                    onClose={() => setIsPaymentModalOpen(false)}
                    onSuccess={() => {
                        startTransition(() => {
                            router.refresh();
                        });
                    }}
                />
            )}

            {confirmIssue && <IssueInvoiceConfirmation invoice={invoice} pending={isIssuingDraft} onClose={() => setConfirmIssue(false)} onConfirm={handleIssueDraft}/>}
            <ConfirmActionModal
                isOpen={isDiscardConfirmOpen}
                onClose={() => setIsDiscardConfirmOpen(false)}
                variant="delete"
                invoiceNumber={invoice.invoiceNumber}
                onConfirm={handleDiscardDraft}
            />
            <ConfirmActionModal
                isOpen={confirmAction !== null}
                onClose={() => setConfirmAction(null)}
                variant={confirmAction ?? 'void'}
                invoiceNumber={invoice.invoiceNumber}
                onConfirm={async () => {
                    startTransition(async () => {
                        try {
                            await voidInvoice(invoice.id);
                            router.refresh();
                        } catch (err) {
                            const message = err instanceof Error ? err.message : String(err);
                            toast({ title: 'Error', message: message || 'Action failed', variant: 'error' });
                        }
                    });
                }}
            />

            {previewType !== null && (
                <PDFPreviewModal
                    isOpen={true}
                    onClose={() => setPreviewType(null)}
                    title={previewType === 'invoice' ? 'Invoice Preview' : 'Receipt Preview'}
                    fileName={previewType === 'invoice' ? `Invoice-${invoice.invoiceNumber}.pdf` : `Receipt-${invoice.invoiceNumber}.pdf`}
                    previewType={previewType}
                    invoice={invoice}
                    organisationName={organisationName}
                />
            )}

            {/* Transition Blocker Overlay */}
            {isPending && (
                <div className="fixed inset-0 bg-black/40 backdrop-blur-[1px] flex items-center justify-center z-[250] animate-in fade-in duration-150">
                    <div className="flex items-center gap-3 bg-card border border-border px-6 py-4 rounded-2xl text-base font-bold text-foreground shadow-2xl animate-in zoom-in-95 duration-150">
                        <Loader2 className="w-5 h-5 animate-spin text-accent" />
                        Updating Invoice...
                    </div>
                </div>
            )}
        </div>
    );
}
