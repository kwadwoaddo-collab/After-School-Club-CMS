import { db } from '@/db';
import { auditEvents, bookings, centreMemberships, centres, children, invoices, registrations, orgMemberships } from '@/db/schema';
import { and, count, eq, gt, inArray, isNull } from 'drizzle-orm';
import { getApiSession } from '@/lib/session';
import { isValidUuid } from '@/lib/uuid';

export type CentreArchiveAuth =
    | { ok: false; status: 400 | 401 | 403 | 404; error: string }
    | { ok: true; userId: string; organisationId: string; centreId: string; centre: typeof centres.$inferSelect };

/** ORG_OWNER-only, tenant-scoped lookup shared by the archive-impact / archive / restore routes. */
export async function authoriseCentreArchive(centreId: string): Promise<CentreArchiveAuth> {
    const session = await getApiSession();
    if (!session?.user?.organisationId || !session.user.id) {
        return { ok: false, status: 401, error: 'Unauthorized' };
    }
    if ((session.user as { role?: string }).role !== 'ORG_OWNER') {
        return { ok: false, status: 403, error: 'Forbidden' };
    }
    if (!isValidUuid(centreId)) return { ok: false, status: 400, error: 'Invalid centre ID' };

    const membership = await db.query.orgMemberships.findFirst({
        where: and(eq(orgMemberships.userId, session.user.id), eq(orgMemberships.organisationId, session.user.organisationId)),
        columns: { role: true },
    });
    if (membership?.role !== 'ORG_OWNER') return { ok: false, status: 403, error: 'Forbidden' };

    const centre = await db.query.centres.findFirst({
        where: and(eq(centres.id, centreId), eq(centres.organisationId, session.user.organisationId)),
    });
    if (!centre) return { ok: false, status: 404, error: 'Centre not found' };
    return {
        ok: true,
        userId: session.user.id,
        organisationId: session.user.organisationId,
        centreId,
        centre,
    };
}

export async function countActiveCentres(organisationId: string): Promise<number> {
    const [row] = await db
        .select({ n: count() })
        .from(centres)
        .where(and(eq(centres.organisationId, organisationId), isNull(centres.archivedAt)));
    return Number(row?.n ?? 0);
}

async function n(query: PromiseLike<{ n: number | string }[]>): Promise<number> {
    const [row] = await query;
    return Number(row?.n ?? 0);
}

export async function getCentreArchiveCounts(centreId: string, executor: Pick<typeof db, 'select'> = db) {
    const now = new Date();
    const [childCount, bookingCount, upcomingBookings, registrationCount, invoiceCount, unpaidInvoices, staffMemberships] =
        await Promise.all([
            n(executor.select({ n: count() }).from(children).where(and(eq(children.centreId, centreId), isNull(children.deletedAt)))),
            n(executor.select({ n: count() }).from(bookings).where(eq(bookings.centreId, centreId))),
            n(
                executor
                    .select({ n: count() })
                    .from(bookings)
                    .where(
                        and(
                            eq(bookings.centreId, centreId),
                            gt(bookings.startAt, now),
                            inArray(bookings.status, ['confirmed', 'pending', 'rescheduled'])
                        )
                    )
            ),
            n(executor.select({ n: count() }).from(registrations).where(eq(registrations.centreId, centreId))),
            n(executor.select({ n: count() }).from(invoices).where(eq(invoices.centreId, centreId))),
            n(
                executor
                    .select({ n: count() })
                    .from(invoices)
                    .where(and(eq(invoices.centreId, centreId), inArray(invoices.status, ['sent', 'partially_paid'])))
            ),
            n(executor.select({ n: count() }).from(centreMemberships).where(eq(centreMemberships.centreId, centreId))),
        ]);

    return {
        children: childCount,
        bookings: bookingCount,
        upcomingBookings,
        registrations: registrationCount,
        invoices: invoiceCount,
        unpaidInvoices,
        staffMemberships,
    };
}

export type ArchiveOutcome =
    | { kind: 'archived'; archivedAt: Date }
    | { kind: 'already-archived'; archivedAt: Date }
    | { kind: 'last-active-centre' }
    | { kind: 'open-items'; counts: Awaited<ReturnType<typeof getCentreArchiveCounts>> };

/**
 * Archive a centre atomically: last-active-centre guard, open-items acknowledgement, the update and the
 * audit row all commit together or not at all. Nothing but centres.archived_* is written (no cascade).
 */
export async function archiveCentreInTransaction(args: {
    organisationId: string;
    userId: string;
    centre: { id: string; name: string };
    reason: string | null;
    acknowledgeOpenItems: boolean;
}): Promise<ArchiveOutcome> {
    const { organisationId, userId, centre, acknowledgeOpenItems } = args;
    return db.transaction(async (tx) => {
        await assertLiveArchiveOwner(tx, userId, organisationId);
        // Lock the org's centre rows so two concurrent archives cannot both pass the last-centre guard.
        const rows = await tx
            .select({ id: centres.id, archivedAt: centres.archivedAt })
            .from(centres)
            .where(eq(centres.organisationId, organisationId))
            .orderBy(centres.id)
            .for('update');
        const current = rows.find((r) => r.id === centre.id);
        if (!current) throw new Error('Centre not found');
        if (current?.archivedAt) return { kind: 'already-archived', archivedAt: current.archivedAt } as const;
        if (rows.filter((r) => r.id !== centre.id && !r.archivedAt).length === 0) {
            return { kind: 'last-active-centre' } as const;
        }

        const counts = await getCentreArchiveCounts(centre.id, tx);
        if ((counts.unpaidInvoices > 0 || counts.upcomingBookings > 0) && !acknowledgeOpenItems) {
            return { kind: 'open-items', counts } as const;
        }

        const archivedAt = new Date();
        await tx
            .update(centres)
            .set({ archivedAt, archivedBy: userId, archiveReason: null, updatedAt: archivedAt })
            .where(and(eq(centres.id, centre.id), eq(centres.organisationId, organisationId), isNull(centres.archivedAt)));
        await tx.insert(auditEvents).values({
            organisationId,
            userId,
            eventType: 'centre_archived',
            eventData: JSON.stringify({
                centreId: centre.id,
                centreName: centre.name,
                counts,
                acknowledgedOpenItems: counts.unpaidInvoices > 0 || counts.upcomingBookings > 0,
            }),
        });
        return { kind: 'archived', archivedAt } as const;
    });
}

/** A shared membership lock prevents demotion racing the archive/restore commit. */
export async function assertLiveArchiveOwner(executor: Pick<typeof db, 'select'>, userId: string, organisationId: string) {
    const [membership] = await executor.select({ role: orgMemberships.role }).from(orgMemberships)
        .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.organisationId, organisationId))).for('share');
    if (membership?.role !== 'ORG_OWNER') throw new CentreArchiveForbiddenError();
}
export class CentreArchiveForbiddenError extends Error {}
