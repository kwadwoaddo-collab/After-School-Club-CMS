import { isCentreArchiveSameOrigin } from '@/lib/centre-archive-origin';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { auditEvents, centres } from '@/db/schema';
import { logger } from '@/lib/logger';
import { authoriseCentreArchive, assertLiveArchiveOwner, CentreArchiveForbiddenError } from '@/lib/centre-archive';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    if (!isCentreArchiveSameOrigin(request)) return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 });
    try {
        const { id } = await params;
        const auth = await authoriseCentreArchive(id);
        if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

        await db.transaction(async (tx) => {
            await assertLiveArchiveOwner(tx, auth.userId, auth.organisationId);
            const [updated] = await tx
                .update(centres)
                .set({ archivedAt: null, archivedBy: null, archiveReason: null, updatedAt: new Date() })
                .where(
                    and(
                        eq(centres.id, id),
                        eq(centres.organisationId, auth.organisationId),
                        isNotNull(centres.archivedAt)
                    )
                )
                .returning({ id: centres.id });

            if (updated) {
                await tx.insert(auditEvents).values({
                    organisationId: auth.organisationId,
                    userId: auth.userId,
                    eventType: 'centre_restored',
                    eventData: JSON.stringify({ centreId: id, centreName: auth.centre.name }),
                });
            }

        });

        revalidatePath('/dashboard', 'layout');
        return NextResponse.json({ ok: true });
    } catch (error) {
        if (error instanceof CentreArchiveForbiddenError) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        logger.error('[Centre restore] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
