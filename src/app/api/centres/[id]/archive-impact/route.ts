import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { authoriseCentreArchive, countActiveCentres, getCentreArchiveCounts } from '@/lib/centre-archive';

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const auth = await authoriseCentreArchive(id);
        if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

        const [counts, activeCount] = await Promise.all([
            getCentreArchiveCounts(id),
            countActiveCentres(auth.organisationId),
        ]);

        return NextResponse.json({
            centreName: auth.centre.name,
            isLastActiveCentre: !auth.centre.archivedAt && activeCount <= 1,
            counts,
        });
    } catch (error) {
        logger.error('[Centre archive-impact] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
