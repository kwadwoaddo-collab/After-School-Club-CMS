import { db } from '@/db';
import { bookings, centreMemberships, centres, children, invoices, registrations } from '@/db/schema';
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

export async function getCentreArchiveCounts(centreId: string) {
    const now = new Date();
    const [childCount, bookingCount, upcomingBookings, registrationCount, invoiceCount, unpaidInvoices, staffMemberships] =
        await Promise.all([
            n(db.select({ n: count() }).from(children).where(and(eq(children.centreId, centreId), isNull(children.deletedAt)))),
            n(db.select({ n: count() }).from(bookings).where(eq(bookings.centreId, centreId))),
            n(
                db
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
            n(db.select({ n: count() }).from(registrations).where(eq(registrations.centreId, centreId))),
            n(db.select({ n: count() }).from(invoices).where(eq(invoices.centreId, centreId))),
            n(
                db
                    .select({ n: count() })
                    .from(invoices)
                    .where(and(eq(invoices.centreId, centreId), inArray(invoices.status, ['sent', 'partially_paid'])))
            ),
            n(db.select({ n: count() }).from(centreMemberships).where(eq(centreMemberships.centreId, centreId))),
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
