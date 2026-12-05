import { isCentreArchiveSameOrigin } from '@/lib/centre-archive-origin';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { archiveCentreInTransaction, authoriseCentreArchive, CentreArchiveForbiddenError } from '@/lib/centre-archive';

const archiveSchema = z.object({
    confirmName: z.string().max(255),
    // Deprecated compatibility input: deliberately discarded; no personal data is persisted.
    reason: z.string().trim().max(500).optional(),
    // Must be true when the centre has unpaid invoices or upcoming bookings (server returns 409 otherwise).
    acknowledgeOpenItems: z.boolean().optional(),
});

/** POST /api/centres/[id]/archive — ORG_OWNER only. Soft-archive; never deletes data. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    if (!isCentreArchiveSameOrigin(request)) return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 });
    try {
        const { id } = await params;
        const auth = await authoriseCentreArchive(id);
        if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

        // Idempotent: already archived → success, nothing changes.
        if (auth.centre.archivedAt) {
            return NextResponse.json({ ok: true, archivedAt: auth.centre.archivedAt.toISOString() });
        }

        const rawBody = await request.json().catch(() => null);
        const parsed = archiveSchema.safeParse(rawBody);
        if (!parsed.success) {
            return NextResponse.json({ error: 'confirmName is required' }, { status: 400 });
        }
        // Case-sensitive, trimmed comparison, verified server-side.
        if (parsed.data.confirmName.trim() !== auth.centre.name.trim()) {
            return NextResponse.json(
                { error: 'The centre name you typed does not match', code: 'CONFIRMATION_MISMATCH' },
                { status: 400 }
            );
        }

        const outcome = await archiveCentreInTransaction({
            organisationId: auth.organisationId,
            userId: auth.userId,
            centre: { id, name: auth.centre.name },
            reason: null,
            acknowledgeOpenItems: parsed.data.acknowledgeOpenItems === true,
        });

        if (outcome.kind === 'last-active-centre') {
            return NextResponse.json(
                { error: 'You cannot archive your last active centre. Create another centre first.', code: 'LAST_ACTIVE_CENTRE' },
                { status: 409 }
            );
        }
        if (outcome.kind === 'open-items') {
            return NextResponse.json(
                {
                    error: 'This centre has unpaid invoices or upcoming bookings. Confirm you want to remove it anyway.',
                    code: 'OPEN_ITEMS_ACK_REQUIRED',
                    counts: outcome.counts,
                },
                { status: 409 }
            );
        }

        revalidatePath('/dashboard', 'layout');
        return NextResponse.json({ ok: true, archivedAt: outcome.archivedAt.toISOString() });
    } catch (error) {
        if (error instanceof CentreArchiveForbiddenError) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        logger.error('[Centre archive] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
