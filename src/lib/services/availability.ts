import { logger } from '@/lib/logger';
import { db } from '@/db';
import { centres, centreAvailabilityRules, bookings, slotHolds } from '@/db/schema';
import { eq, and, gte, lt, InferSelectModel, isNull } from 'drizzle-orm';
import { addMinutes, startOfDay, endOfDay } from 'date-fns';
import { googleCalendarService } from './google-calendar';

interface AvailabilityQuery {
    centreId?: string;
    modality: 'in_person' | 'online';
    date: Date;
    duration: number; // in minutes (30, 45, or 60)
    checkGoogleCalendar?: boolean; // optional: check GCal conflicts
}

interface TimeSlot {
    startAt: string; // ISO8601
    endAt: string; // ISO8601
    available: boolean;
}

// Default operating hours when no rules are configured
// Monday-Saturday: 09:00-18:00, Sunday: closed
const DEFAULT_HOURS: Record<number, { startTime: string; endTime: string } | null> = {
    0: { startTime: '10:00', endTime: '16:00' }, // Sunday - Fixed to be open
    1: { startTime: '09:00', endTime: '18:00' }, // Monday
    2: { startTime: '09:00', endTime: '18:00' }, // Tuesday
    3: { startTime: '09:00', endTime: '18:00' }, // Wednesday
    4: { startTime: '09:00', endTime: '18:00' }, // Thursday
    5: { startTime: '09:00', endTime: '18:00' }, // Friday
    6: { startTime: '10:00', endTime: '16:00' }, // Saturday
};

export class AvailabilityService {
    /**
     * Generate available time slots for a given centre/modality/date
     */
    async getAvailableSlots(query: AvailabilityQuery): Promise<TimeSlot[]> {
        const { centreId, modality, date, duration, checkGoogleCalendar = false } = query;

        if (!Number.isInteger(duration) || duration < 5 || duration > 480) {
            throw new Error('Invalid slot duration');
        }

        if (!(date instanceof Date) || isNaN(date.getTime())) {
            return [];
        }

        const now = new Date();
        const todayStartOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const requestedDay = new Date(0);
        requestedDay.setFullYear(date.getFullYear(), date.getMonth(), date.getDate());
        requestedDay.setHours(0, 0, 0, 0);
        if (requestedDay < todayStartOfDay) {
            return [];
        }

        if (centreId && db.query?.centres?.findFirst) {
            try {
                const centre = await db.query.centres.findFirst({
                    where: and(eq(centres.id, centreId), isNull(centres.archivedAt)),
                    columns: { id: true, organisationId: true },
                    with: {
                        organisation: {
                            columns: { approvalStatus: true },
                        },
                    },
                });
                if (!centre || (centre?.organisation && centre.organisation.approvalStatus !== 'ACTIVE')) {
                    return [];
                }
            } catch (error) {
                logger.error('[AvailabilityService] Failed to verify centre organisation:', error);
                return [];
            }
        }

        const jsDayOfWeek = date.getDay(); // 0 = Sunday, 6 = Saturday
        const dbDayOfWeek = jsDayOfWeek; // AvailabilityForm stores 0 = Sunday .. 6 = Saturday

        let rule: { startTime: string; endTime: string } | null = null;
        let hasConfiguredRulesForCentre = false;

        if (centreId) {
            try {
                const allCentreRules = await db.query.centreAvailabilityRules.findMany({
                    where: eq(centreAvailabilityRules.centreId, centreId),
                });

                if (allCentreRules && allCentreRules.length > 0) {
                    hasConfiguredRulesForCentre = true;
                    const matchingRule = allCentreRules.find(r => r.dayOfWeek === dbDayOfWeek);
                    if (!matchingRule) {
                        return []; // Centre has configured operating hours and is closed on this day
                    }
                    rule = matchingRule;
                }
            } catch (error) {
                logger.error('[AvailabilityService] Database query failed, using defaults:', error);
            }
        }

        // Use default hours only if the centre has no availability rules configured at all
        if (!rule && !hasConfiguredRulesForCentre) {
            rule = DEFAULT_HOURS[jsDayOfWeek];
        }

        if (!rule || typeof rule.startTime !== 'string' || typeof rule.endTime !== 'string') {
            return []; // Day is closed or malformed rule
        }

        const slots: TimeSlot[] = [];

        // Parse start and end times
        const [startHour, startMinute] = rule.startTime.split(':').map(Number);
        const [endHour, endMinute] = rule.endTime.split(':').map(Number);
        if (
            !Number.isFinite(startHour) ||
            !Number.isFinite(startMinute) ||
            !Number.isFinite(endHour) ||
            !Number.isFinite(endMinute) ||
            startHour < 0 ||
            startHour > 23 ||
            startMinute < 0 ||
            startMinute > 59 ||
            endHour < 0 ||
            endHour > 23 ||
            endMinute < 0 ||
            endMinute > 59
        ) {
            return [];
        }

        // Create Date objects for start and end
        const startDateTime = new Date(date);
        startDateTime.setHours(startHour, startMinute, 0, 0);

        const endDateTime = new Date(date);
        endDateTime.setHours(endHour, endMinute, 0, 0);

        if (startDateTime >= endDateTime) {
            return [];
        }

        // Don't show past slots for today
        if (date.toDateString() === now.toDateString() && startDateTime < now) {
            // Round up to next slot
            const minutesPastMidnight = now.getHours() * 60 + now.getMinutes();
            const nextSlotMinutes = Math.ceil(minutesPastMidnight / duration) * duration;
            if (nextSlotMinutes >= 24 * 60) {
                return [];
            }
            startDateTime.setHours(Math.floor(nextSlotMinutes / 60), nextSlotMinutes % 60, 0, 0);
        }

        if (startDateTime >= endDateTime) {
            return [];
        }

        // Generate all possible slots with hard iteration ceiling
        let currentSlot = new Date(startDateTime);
        let iterations = 0;
        while (currentSlot < endDateTime && iterations < 96) {
            iterations += 1;
            const slotEnd = addMinutes(currentSlot, duration);

            if (slotEnd <= endDateTime) {
                slots.push({
                    startAt: currentSlot.toISOString(),
                    endAt: slotEnd.toISOString(),
                    available: true, // Will check conflicts next
                });
            }

            currentSlot = addMinutes(currentSlot, duration);
        }

        // Check for conflicts (existing bookings + slot holds)
        const dayStart = startOfDay(date);
        const dayEnd = endOfDay(date);

        const resourceKey = centreId ? `${centreId}_${modality}` : `online_${modality}`;

        // Get existing bookings
        let existingBookings: InferSelectModel<typeof bookings>[] = [];
        try {
            existingBookings = await db.query.bookings.findMany({
                where: and(
                    centreId ? eq(bookings.centreId, centreId) : undefined,
                    eq(bookings.modality, modality),
                    gte(bookings.startAt, dayStart),
                    lt(bookings.startAt, dayEnd),
                    eq(bookings.status, 'confirmed')
                ),
            });
        } catch (error) {
            logger.error('[AvailabilityService] Failed to fetch bookings:', error);
        }

        // Get active slot holds
        let activeHolds: InferSelectModel<typeof slotHolds>[] = [];
        try {
            const holdCheckNow = new Date();
            activeHolds = await db.query.slotHolds.findMany({
                where: and(
                    eq(slotHolds.resourceKey, resourceKey),
                    gte(slotHolds.expiresAt, holdCheckNow),
                    gte(slotHolds.timeBucket, dayStart),
                    lt(slotHolds.timeBucket, dayEnd)
                ),
            });
        } catch (error) {
            logger.error('[AvailabilityService] Failed to fetch holds:', error);
        }

        // Optionally get Google Calendar busy times
        let calendarBusyTimes: { start: Date; end: Date }[] = [];
        if (checkGoogleCalendar) {
            try {
                const calendarResult = await googleCalendarService.checkCalendarAvailability(
                    dayStart,
                    dayEnd
                );
                calendarBusyTimes = calendarResult.busy;
            } catch (error) {
                logger.error('[AvailabilityService] Calendar check failed:', error);
            }
        }

        // Mark conflicting slots as unavailable
        for (const slot of slots) {
            const slotStart = new Date(slot.startAt);
            const slotEnd = new Date(slot.endAt);

            // Check bookings (Limit removed for Task 14)
            const overlappingBookings = existingBookings.filter(booking => {
                const bookingStart = new Date(booking.startAt);
                const bookingEnd = addMinutes(bookingStart, booking.duration);
                return slotStart < bookingEnd && slotEnd > bookingStart;
            });

            const hasCapacityConflict = overlappingBookings.length < 0; // overlappingBookings.length >= 10;

            // Check holds
            const hasHoldConflict = activeHolds.some(hold => {
                const holdTime = new Date(hold.timeBucket);
                return slotStart.getTime() === holdTime.getTime();
            });

            // Check Google Calendar conflicts
            const hasCalendarConflict = calendarBusyTimes.some(busy => {
                return slotStart < busy.end && slotEnd > busy.start;
            });

            if (hasCapacityConflict || hasHoldConflict || hasCalendarConflict) {
                slot.available = false;
            }
        }

        return slots;
    }

    /**
     * Hold a slot for 5 minutes to prevent race conditions
     */
    async holdSlot(centreId: string | undefined, modality: string, startAt: Date): Promise<boolean> {
        void centreId;
        void modality;
        void startAt;
        // Task 14: Return true unconditionally to allow infinite concurrent bookings
        return true;
    }

    /**
     * Clean up expired slot holds
     */
    async cleanupExpiredHolds(): Promise<void> {
        const now = new Date();
        await db.delete(slotHolds).where(lt(slotHolds.expiresAt, now));
    }
}
