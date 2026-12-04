'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Archive, Loader2, RotateCcw, X } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';
import { useDialogFocusTrap } from '@/components/ui/useDialogFocusTrap';
import { Button } from '@/components/ui/Button';

export interface ArchivedCentreRow {
    id: string;
    name: string;
    archivedAt: string | null;
}

export function ArchivedCentresList({ centres }: { centres: ArchivedCentreRow[] }) {
    const router = useRouter();
    const { toast } = useToast();
    const dialogRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const descId = useId();
    const [pendingRestore, setPendingRestore] = useState<ArchivedCentreRow | null>(null);
    const [restoringId, setRestoringId] = useState<string | null>(null);
    const [restoreError, setRestoreError] = useState<string | null>(null);

    const closeConfirm = () => {
        if (restoringId !== null) return;
        setPendingRestore(null);
        setRestoreError(null);
    };

    useDialogFocusTrap(pendingRestore !== null, dialogRef, closeConfirm);

    if (centres.length === 0) return null;

    const openConfirm = (c: ArchivedCentreRow) => {
        setRestoreError(null);
        setPendingRestore(c);
    };

    const confirmRestore = async () => {
        if (!pendingRestore || restoringId !== null) return;
        const target = pendingRestore;
        setRestoringId(target.id);
        setRestoreError(null);
        try {
            const res = await fetch(`/api/centres/${target.id}/restore`, { method: 'POST' });
            if (!res.ok) {
                const body = (await res.json().catch(() => ({}))) as { error?: string };
                const message = body.error || 'Could not restore this centre.';
                setRestoreError(message);
                toast('Restore failed', message, 'error');
                return;
            }
            setPendingRestore(null);
            toast('Centre restored', `${target.name} is active again.`, 'success');
            router.refresh();
        } catch {
            const message = 'Network error. Nothing was changed.';
            setRestoreError(message);
            toast('Restore failed', message, 'error');
        } finally {
            setRestoringId(null);
        }
    };

    return (
        <section aria-labelledby="archived-centres-heading" className="space-y-3">
            <h2 id="archived-centres-heading" className="text-card-heading text-text flex items-center gap-2">
                <Archive className="w-4 h-4 text-text-muted" aria-hidden="true" />
                Archived centres
                <span className="px-2 py-0.5 rounded-sm bg-page border border-border-subtle text-text-muted text-xs font-medium">
                    {centres.length}
                </span>
            </h2>
            <ul className="rounded-lg border border-border bg-surface divide-y divide-border-subtle">
                {centres.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                            <p className="text-table-value font-medium text-text truncate">{c.name}</p>
                            {c.archivedAt && (
                                <p className="text-metadata">
                                    Archived {new Date(c.archivedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                                </p>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => openConfirm(c)}
                            disabled={restoringId !== null}
                            aria-label={`Restore ${c.name}`}
                            className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-md border border-border text-sm font-medium text-text hover:bg-page focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
                        >
                            {restoringId === c.id
                                ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                : <RotateCcw className="w-4 h-4" aria-hidden="true" />}
                            Restore
                        </button>
                    </li>
                ))}
            </ul>

            {pendingRestore && (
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
                            onClick={closeConfirm}
                            disabled={restoringId !== null}
                            aria-label="Close dialog"
                            className="absolute top-4 right-4 w-11 h-11 rounded-full flex items-center justify-center text-text-muted hover:text-text hover:bg-page focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
                        >
                            <X className="w-4 h-4" aria-hidden="true" />
                        </button>

                        <div className="flex items-start gap-3 pr-10">
                            <div className="w-10 h-10 rounded-full bg-accent-soft text-accent flex items-center justify-center flex-shrink-0">
                                <RotateCcw className="w-5 h-5" aria-hidden="true" />
                            </div>
                            <div>
                                <h3 id={titleId} className="text-card-heading text-text">
                                    Restore {pendingRestore.name}?
                                </h3>
                                <div id={descId} className="text-small-body text-text-secondary mt-2 space-y-2">
                                    <p>
                                        Restoring <strong>{pendingRestore.name}</strong> makes the centre active again and immediately re-enables:
                                    </p>
                                    <ul className="list-disc pl-5 space-y-1">
                                        <li>Staff and manager memberships assigned to this centre</li>
                                        <li>Public booking and registration portals</li>
                                        <li>Scheduled billing, reminder and digest automation</li>
                                        <li>Any pending queued communications for this centre</li>
                                    </ul>
                                </div>
                            </div>
                        </div>

                        {restoreError && (
                            <p role="alert" className="mt-4 text-small-body font-medium text-danger">
                                {restoreError}
                            </p>
                        )}

                        <div className="mt-6 flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
                            <Button
                                type="button"
                                variant="secondary"
                                size="lg"
                                onClick={closeConfirm}
                                disabled={restoringId !== null}
                            >
                                Cancel
                            </Button>
                            <Button
                                type="button"
                                variant="default"
                                size="lg"
                                onClick={confirmRestore}
                                disabled={restoringId !== null}
                            >
                                {restoringId === pendingRestore.id
                                    ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                    : <RotateCcw className="w-4 h-4" aria-hidden="true" />}
                                {restoringId === pendingRestore.id ? 'Restoring…' : 'Confirm restore'}
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}

export default ArchivedCentresList;
