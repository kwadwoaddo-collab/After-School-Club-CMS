'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Archive, Loader2, RotateCcw } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';

export interface ArchivedCentreRow {
    id: string;
    name: string;
    archivedAt: string | null;
}

export function ArchivedCentresList({ centres }: { centres: ArchivedCentreRow[] }) {
    const router = useRouter();
    const { toast } = useToast();
    const [restoringId, setRestoringId] = useState<string | null>(null);

    if (centres.length === 0) return null;

    const restore = async (c: ArchivedCentreRow) => {
        setRestoringId(c.id);
        try {
            const res = await fetch(`/api/centres/${c.id}/restore`, { method: 'POST' });
            if (!res.ok) {
                const body = (await res.json().catch(() => ({}))) as { error?: string };
                toast('Restore failed', body.error || 'Could not restore this centre.', 'error');
                return;
            }
            toast('Centre restored', `${c.name} is active again.`, 'success');
            router.refresh();
        } catch {
            toast('Restore failed', 'Network error. Nothing was changed.', 'error');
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
                            onClick={() => restore(c)}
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
        </section>
    );
}

export default ArchivedCentresList;
