import { db } from '@/db';
import { bookings, bookingAttendees, children, centres } from '@/db/schema';
import { eq, sql, and, gte, lt, asc, inArray, isNull } from 'drizzle-orm';
import Link from 'next/link';
import { Calendar, ChevronRight } from 'lucide-react';
import { startOfDay, endOfDay, format } from 'date-fns';
import { cn } from '@/components/ui/utils';
import { Card } from '@/components/ui/Card';

// Only the fields this component actually reads — not the full organisation row.

const BOOKING_STATUS_LABELS: Record<string, string> = {
    confirmed: "Confirmed",
    signed_up: "Signed Up",
    pending: "Pending",
    in_progress: "In Progress",
    completed: "Completed",
    cancelled: "Cancelled",
    rescheduled: "Rescheduled",
    did_not_attend: "Did Not Attend",
};

function formatBookingStatus(status: string | null | undefined): string {
    if (!status) return "Unknown";
    if (BOOKING_STATUS_LABELS[status]) return BOOKING_STATUS_LABELS[status];
    return status
        .split("_")
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ""))
        .join(" ");
}

export default async function DashboardSchedule({
    org,
    activeCentreId,
    accessibleCentreIds,
    hasCentres,
    userRole,
    isOwner,
}: {
    org: { id: string };
    activeCentreId?: string;
    accessibleCentreIds: string[];
    hasCentres: boolean;
    userRole?: string;
    isOwner?: boolean;
}) {
    const now = new Date();
    const effectiveIsOwner = isOwner ?? userRole === 'ORG_OWNER';

    // D2 (Milestone 3M) + Blind Spot #1: Scope Today's Schedule to the user's accessible centres
    // and fail closed (`sql`false``) for non-owner staff with zero assigned centres.
    const centreScopeCondition = activeCentreId && activeCentreId !== 'all'
        ? eq(bookings.centreId, activeCentreId)
        : hasCentres
            ? inArray(bookings.centreId, accessibleCentreIds)
            : effectiveIsOwner
                ? and(eq(centres.organisationId, org.id), isNull(centres.archivedAt))
                : sql`false`;

    const todayBookings = await db.select({
        id: bookings.id,
        centreId: bookings.centreId,
        startAt: bookings.startAt,
        status: bookings.status,
        childName: sql<string>`concat(${children.firstName}, ' ', ${children.lastName})`,
        centreName: centres.name,
    })
    .from(bookings)
    .leftJoin(bookingAttendees, eq(bookingAttendees.bookingId, bookings.id))
    .leftJoin(children, eq(children.id, bookingAttendees.childId))
    .innerJoin(centres, eq(centres.id, bookings.centreId))
    .where(and(
        centreScopeCondition,
        gte(bookings.startAt, startOfDay(now)),
        lt(bookings.startAt, endOfDay(now))
    ))
    .orderBy(asc(bookings.startAt))
    .limit(10);

    const registerHref = activeCentreId && activeCentreId !== 'all'
        ? `/dashboard/attendance?centre=${activeCentreId}`
        : '/dashboard/attendance';

    return (
        <Card className="overflow-hidden flex flex-col h-full">
            <div className="px-5 py-4 flex items-center justify-between border-b border-border">
                <div className="flex items-center gap-2">
                    <Calendar className="size-4 text-text-muted" aria-hidden="true" />
                    <h2 className="font-semibold text-sm text-text">Today&apos;s Bookings</h2>
                    <span className="text-text-muted">·</span>
                    <span className="text-xs text-text-muted">{format(now, 'MMM d, yyyy')}</span>
                </div>
                {userRole !== 'TUTOR' && (
                    <Link
                        href="/dashboard/bookings"
                        className="inline-flex items-center min-h-6 min-w-6 py-1 gap-1 text-xs text-accent hover:text-accent/80 font-medium transition-colors"
                    >
                        View all
                        <ChevronRight className="size-3" aria-hidden="true" />
                    </Link>
                )}
            </div>
            {todayBookings.length === 0 ? (
                <div className="px-5 py-12 flex flex-col items-center gap-2 text-center flex-1 justify-center">
                    <Calendar className="size-8 text-text-muted/30" aria-hidden="true" />
                    <p className="text-sm font-medium text-text-muted">No bookings recorded for today</p>
                    <p className="text-xs text-text-muted">Regular attendance schedules are shown in the register.</p>
                </div>
            ) : (
                <div className="flex-1 overflow-y-auto divide-y divide-border-subtle">
                    {todayBookings.map((booking) => {
                        const bookingDate = format(new Date(booking.startAt), 'yyyy-MM-dd');
                        const rowCentreId = booking.centreId || (activeCentreId && activeCentreId !== 'all' ? activeCentreId : undefined);
                        const rowHref = userRole === 'TUTOR'
                            ? `/dashboard/attendance?date=${bookingDate}${rowCentreId ? `&centre=${rowCentreId}` : ''}`
                            : `/dashboard/bookings/${booking.id}`;

                        return (
                            <Link key={booking.id} href={rowHref}
                                className="flex items-center gap-3 px-5 py-3 hover:bg-page transition-colors">
                                <span className="text-xs font-mono tabular-nums text-text-muted w-10 flex-shrink-0">
                                {format(new Date(booking.startAt), 'HH:mm')}
                                </span>
                                <span className="flex-1 text-sm font-medium text-text truncate">
                                {booking.childName ?? 'Unknown'}
                                </span>
                                <span className="text-xs text-text-muted truncate hidden sm:block">{booking.centreName}</span>
                                <span className={cn('text-xs font-semibold px-2 py-0.5 rounded-sm border',
                                    booking.status === 'confirmed' || booking.status === 'completed' || booking.status === 'signed_up' ? 'bg-success-soft text-success border-success/20' :
                                    booking.status === 'pending' || booking.status === 'did_not_attend' ? 'bg-warning-soft text-warning border-warning/20' :
                                    booking.status === 'cancelled' ? 'bg-danger-soft text-danger border-danger/20' :
                                    'bg-page text-text-muted border-border'
                                )}>{formatBookingStatus(booking.status)}</span>
                                <ChevronRight className="size-4 text-text-muted flex-shrink-0" />
                            </Link>
                        );
                    })}
                </div>
            )}
            <Link href={registerHref} className="px-5 py-3 text-sm font-medium text-accent hover:underline border-t border-border">
                View today&apos;s register
            </Link>
        </Card>
    );
}
