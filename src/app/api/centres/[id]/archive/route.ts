import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { auditEvents, centres } from '@/db/schema';
import { logger } from '@/lib/logger';
import { authoriseCentreArchive, countActiveCentres, getCentreArchiveCounts } from '@/lib/centre-archive';

const archiveSchema = z.object({
    confirmName: z.string().max(255),
    reason: z.string().trim().max(500).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
        if (parsed.data.confirmName.trim() !== auth.centre.name.trim()) {
            return NextResponse.json({ error: 'The centre name you typed does not match' }, { status: 400 });
        }

        if ((await countActiveCentres(auth.organisationId)) <= 1) {
            return NextResponse.json(
                { error: 'You cannot archive your last active centre. Create another centre first.' },
                { status: 409 }
            );
        }

        const archivedAt = new Date();
        const [updated] = await db
            .update(centres)
            .set({
                archivedAt,
                archivedBy: auth.userId,
                archiveReason: parsed.data.reason || null,
                updatedAt: archivedAt,
            })
            .where(
                and(
                    eq(centres.id, id),
                    eq(centres.organisationId, auth.organisationId),
                    isNull(centres.archivedAt)
                )
            )
            .returning({ id: centres.id });

        if (updated) {
            const counts = await getCentreArchiveCounts(id).catch(() => null);
            await db.insert(auditEvents).values({
                organisationId: auth.organisationId,
                userId: auth.userId,
                eventType: 'centre_archived',
                eventData: JSON.stringify({
                    centreId: id,
                    centreName: auth.centre.name,
                    reason: parsed.data.reason || null,
                    counts,
                }),
            });
        }

        revalidatePath('/dashboard', 'layout');
        return NextResponse.json({ ok: true, archivedAt: archivedAt.toISOString() });
    } catch (error) {
        logger.error('[Centre archive] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
