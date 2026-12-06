import { db } from '@/db';
import { centres } from '@/db/schema';
import { and, eq, isNull } from 'drizzle-orm';

/** Use the transaction executor for writes: the share lock serialises with centre archive. */
export async function assertCentreActive(centreId: string, organisationId: string, executor: Pick<typeof db, 'select'> = db) {
    const [centre] = await executor.select({ id: centres.id }).from(centres)
        .where(and(eq(centres.id, centreId), eq(centres.organisationId, organisationId), isNull(centres.archivedAt)))
        .for('share');
    if (!centre) throw new Error('Centre not found or archived');
}
