import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { auditEvents, centres } from '@/db/schema';
import { logger } from '@/lib/logger';
import { authoriseCentreArchive } from '@/lib/centre-archive';

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const auth = await authoriseCentreArchive(id);
        if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

        // Idempotent: already active → success.
        if (!auth.centre.archivedAt) return NextResponse.json({ ok: true });

        const [updated] = await db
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
            await db.insert(auditEvents).values({
                organisationId: auth.organisationId,
                userId: auth.userId,
                eventType: 'centre_restored',
                eventData: JSON.stringify({ centreId: id, centreName: auth.centre.name }),
            });
        }

        revalidatePath('/dashboard', 'layout');
        return NextResponse.json({ ok: true });
    } catch (error) {
        logger.error('[Centre restore] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
