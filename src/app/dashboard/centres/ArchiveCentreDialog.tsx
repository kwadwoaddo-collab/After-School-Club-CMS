'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Archive, Loader2, X } from 'lucide-react';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';
import { Button } from '@/components/ui/Button';

export interface ArchiveImpact {
    centreName?: string;
    /** Optional: the server always enforces the last-centre guard with a 409 regardless. */
    isLastActiveCentre?: boolean;
    counts: {
        children: number;
        bookings: number;
        /** Backend may name this futureBookings or upcomingBookings; both are accepted. */
        futureBookings?: number;
        upcomingBookings?: number;
        registrations: number;
        invoices: number;
        unpaidInvoices: number;
        staffMemberships: number;
    };
}

interface ArchiveCentreDialogProps {
    centreId: string;
    centreName: string;
    isOpen: boolean;
    onClose: () => void;
    onArchived: () => void;
}

const COUNT_LABELS: { key: 'children' | 'registrations' | 'bookings' | 'invoices' | 'staffMemberships'; label: string }[] = [
    { key: 'children', label: 'Children' },
    { key: 'registrations', label: 'Registrations' },
    { key: 'bookings', label: 'Bookings' },
    { key: 'invoices', label: 'Invoices' },
    { key: 'staffMemberships', label: 'Staff members' },
];

/** Mirrors the server check: case-sensitive, surrounding whitespace ignored. */
export function isConfirmationMatch(typed: string, centreName: string): boolean {
    return typed.trim() === centreName.trim();
}

export function ArchiveCentreDialog({ centreId, centreName, isOpen, onClose, onArchived }: ArchiveCentreDialogProps) {
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const descId = useId();
    const inputId = useId();
    const reasonId = useId();
    const ackId = useId();
    const [impact, setImpact] = useState<ArchiveImpact | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [typed, setTyped] = useState('');
    const [reason, setReason] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    /** Set when the server answers 409 OPEN_ITEMS_ACK_REQUIRED, or up-front from the impact counts. */
    const [serverRequiresAck, setServerRequiresAck] = useState(false);
    const [acknowledged, setAcknowledged] = useState(false);

    const handleClose = () => {
        if (!submitting) onClose();
    };
    useDialogFocusTrap(isOpen, dialogRef, handleClose);

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        setImpact(null);
        setLoadError(null);
        setTyped('');
        setReason('');
        setSubmitError(null);
        setServerRequiresAck(false);
        setAcknowledged(false);
        (async () => {
            try {
                const res = await fetch(`/api/centres/${centreId}/archive-impact`, { cache: 'no-store' });
                if (!res.ok) throw new Error('impact');
                const data = (await res.json()) as ArchiveImpact;
                if (!cancelled) setImpact(data);
            } catch {
                if (!cancelled) setLoadError('Could not load what this centre contains. Close this dialog and try again.');
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [isOpen, centreId]);

    if (!isOpen) return null;

    const blockedLast = impact?.isLastActiveCentre === true;
    const upcoming = impact ? (impact.counts.futureBookings ?? impact.counts.upcomingBookings ?? 0) : 0;
    const hasOutstanding = !!impact && (impact.counts.unpaidInvoices > 0 || upcoming > 0);
    const needsAck = hasOutstanding || serverRequiresAck;
    const canSubmit = !!impact && !blockedLast && !submitting && isConfirmationMatch(typed, centreName) && (!needsAck || acknowledged);

    const submit = async () => {
        if (!canSubmit) return;
        setSubmitting(true);
        setSubmitError(null);
        try {
            const res = await fetch(`/api/centres/${centreId}/archive`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirmName: typed.trim(), reason: reason.trim() || undefined, ...(acknowledged ? { acknowledgeOpenItems: true } : {}) }),
            });
            if (!res.ok) {
                const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
                if (res.status === 409 && body.code === 'OPEN_ITEMS_ACK_REQUIRED') {
                    setServerRequiresAck(true);
                    setAcknowledged(false);
                    setSubmitError('This centre has unpaid invoices or upcoming bookings. Tick the box below to confirm you want to remove it anyway.');
                } else if (res.status === 409) {
                    setSubmitError(body.error || 'This is your only active centre, so it cannot be removed.');
                } else {
                    setSubmitError(body.error || 'Could not remove this centre. Nothing was changed.');
                }
                return;
            }
            onArchived();
        } catch {
            setSubmitError('Network error. Nothing was changed.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={descId}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4"
        >
            <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-surface p-6 text-text shadow-[var(--shadow-popover)]">
                <button
                    type="button"
                    onClick={handleClose}
                    disabled={submitting}
                    aria-label="Close dialog"
                    className="absolute top-4 right-4 w-11 h-11 rounded-full flex items-center justify-center text-text-muted hover:text-text hover:bg-page focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
                >
                    <X className="w-4 h-4" aria-hidden="true" />
                </button>

                <div className="flex items-start gap-3 pr-10">
                    <div className="w-10 h-10 rounded-full bg-danger-soft text-danger flex items-center justify-center flex-shrink-0">
                        <Archive className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div>
                        <h2 id={titleId} className="text-card-heading text-text">Remove centre</h2>
                        <p id={descId} className="text-small-body text-text-secondary mt-1">
                            <strong>{centreName}</strong> will be archived: hidden from staff, parents, the public booking and
                            registration pages and the centre switcher. Nothing is deleted, and you can restore it later.
                        </p>
                    </div>
                </div>

                <div className="mt-5" aria-live="polite">
                    {!impact && !loadError && (
                        <p className="flex items-center gap-2 text-small-body text-text-secondary">
                            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Checking what this centre contains…
                        </p>
                    )}
                    {loadError && (
                        <p role="alert" className="text-small-body font-medium text-danger">{loadError}</p>
                    )}
                    {impact && (
                        <>
                            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                {COUNT_LABELS.map(({ key, label }) => (
                                    <div key={key} className="rounded-md border border-border-subtle bg-page px-3 py-2">
                                        <dt className="text-metadata">{label}</dt>
                                        <dd className="text-table-value font-medium text-text">{impact.counts[key]}</dd>
                                    </div>
                                ))}
                            </dl>
                            {blockedLast && (
                                <p role="alert" className="mt-4 rounded-md bg-danger-soft border border-danger/20 px-3 py-2 text-small-body font-medium text-danger">
                                    This is your only active centre, so it cannot be removed. Add another centre first.
                                </p>
                            )}
                            {hasOutstanding && (
                                <div role="alert" className="mt-4 flex items-start gap-2 rounded-md bg-warning-soft border border-warning/20 px-3 py-2 text-small-body text-text">
                                    <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-warning" aria-hidden="true" />
                                    <p>
                                        <strong>Outstanding items:</strong>{' '}
                                        {impact.counts.unpaidInvoices > 0 && `${impact.counts.unpaidInvoices} unpaid invoice${impact.counts.unpaidInvoices === 1 ? '' : 's'}`}
                                        {impact.counts.unpaidInvoices > 0 && upcoming > 0 && ' and '}
                                        {upcoming > 0 && `${upcoming} upcoming booking${upcoming === 1 ? '' : 's'}`}
                                        . Archiving does not cancel or change them, but parents and staff will no longer be able to reach this centre.
                                    </p>
                                </div>
                            )}
                        </>
                    )}
                </div>

                <div className="mt-5 space-y-4">
                    <div>
                        <label htmlFor={reasonId} className="block text-label text-text-muted mb-1.5">Reason (optional)</label>
                        <input
                            id={reasonId}
                            type="text"
                            maxLength={500}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            disabled={submitting}
                            className="w-full h-11 px-3 rounded-sm text-sm text-text border border-border bg-surface focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-accent"
                        />
                    </div>
                    <div>
                        <label htmlFor={inputId} className="block text-label text-text-muted mb-1.5">
                            Type <strong className="text-text">{centreName}</strong> to confirm
                        </label>
                        <input
                            id={inputId}
                            type="text"
                            autoComplete="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            value={typed}
                            onChange={(e) => setTyped(e.target.value)}
                            disabled={submitting || blockedLast}
                            className="w-full h-11 px-3 rounded-sm text-sm text-text border border-border bg-surface focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-accent disabled:opacity-60"
                        />
                    </div>
                </div>

                {needsAck && impact && (
                    <div className="mt-4">
                        <label htmlFor={ackId} className="flex items-start gap-3 min-h-11 cursor-pointer text-small-body text-text">
                            <input
                                id={ackId}
                                type="checkbox"
                                checked={acknowledged}
                                onChange={(e) => setAcknowledged(e.target.checked)}
                                disabled={submitting}
                                className="mt-0.5 h-5 w-5 flex-shrink-0 accent-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                            />
                            <span>I understand this centre has unpaid invoices or upcoming bookings, and I want to remove it anyway.</span>
                        </label>
                    </div>
                )}

                {submitError && (
                    <p role="alert" className="mt-4 text-small-body font-medium text-danger">{submitError}</p>
                )}

                <div className="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
                    <Button type="button" variant="secondary" size="lg" onClick={handleClose} disabled={submitting}>
                        Cancel
                    </Button>
                    <button
                        type="button"
                        onClick={submit}
                        disabled={!canSubmit}
                        className="inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-md text-sm font-bold bg-danger text-on-danger hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
                        {submitting ? 'Removing…' : 'Remove centre'}
                    </button>
                </div>
            </div>
        </div>
    );
}

export default ArchiveCentreDialog;
