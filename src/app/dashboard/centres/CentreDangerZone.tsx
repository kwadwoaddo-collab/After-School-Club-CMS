'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Archive } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';
import { ArchiveCentreDialog } from './ArchiveCentreDialog';

/** Owner-only. Rendered outside the settings <form> so Enter in the dialog can never submit it. */
export function CentreDangerZone({ centreId, centreName }: { centreId: string; centreName: string }) {
    const router = useRouter();
    const { toast } = useToast();
    const [open, setOpen] = useState(false);

    return (
        <section aria-labelledby="centre-danger-heading" className="max-w-4xl mx-auto mb-36 lg:mb-24 rounded-lg border border-danger/30 bg-surface p-5">
            <h2 id="centre-danger-heading" className="text-card-heading text-danger">Remove centre</h2>
            <p className="text-small-body text-text-secondary mt-1 max-w-2xl">
                Archive this centre to hide it from staff, parents and public pages. Children, bookings, registrations and
                invoices are kept untouched, and you can restore it from the Centres page at any time.
            </p>
            <button
                type="button"
                onClick={() => setOpen(true)}
                className="mt-4 inline-flex items-center gap-2 min-h-11 px-4 rounded-md border border-danger text-sm font-bold text-danger hover:bg-danger-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
                <Archive className="w-4 h-4" aria-hidden="true" />
                Remove centre…
            </button>
            <ArchiveCentreDialog
                centreId={centreId}
                centreName={centreName}
                isOpen={open}
                onClose={() => setOpen(false)}
                onArchived={() => {
                    setOpen(false);
                    toast('Centre removed', `${centreName} has been archived. You can restore it from the Centres page.`, 'success');
                    router.push('/dashboard/centres');
                    router.refresh();
                }}
            />
        </section>
    );
}

export default CentreDangerZone;
