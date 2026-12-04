'use server';
import { assertCentreActive } from '@/lib/centre-active';
/* eslint-disable @typescript-eslint/no-explicit-any */


import { db } from '@/db';
import { bookings, bookingAttendees, children, parents, centres, organisations } from '@/db/schema';
import { eq, and, desc, inArray, isNull, type InferInsertModel } from 'drizzle-orm';

// Partial update payload shared by the two attendance-marking branches below
// (existing-booking and on-demand-booking paths) — both build the same
// column subset of bookingAttendees conditionally before a single .set() call.
type AttendeeUpdateFields = Partial<InferInsertModel<typeof bookingAttendees>>;
import { revalidatePath } from 'next/cache';
import { requireTenantSession } from '@/lib/session';
import type { AttendanceStatus } from '@/lib/attendance';
import { emailService } from '@/lib/services/email';
import { resolveOrCreateParent, resolveOrCreateChild } from '@/lib/services/crm';
import { canUserAccessCentre, getUserAccessibleCentreIds } from '@/lib/permissions';
import { parseInTimezone, DEFAULT_TIMEZONE } from '@/lib/datetime';
import { normalizeSchoolYear } from '@/lib/school-year';
import { initializeBookingEnrolmentOutcomeOnCompletion } from '@/lib/services/booking-outcome-sync';
import { detectMimeFromBytes } from '@/lib/file-validation';

const ASSESSMENT_ALLOWED_MIMES = new Set([
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/webp',
]);
const ASSESSMENT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB decoded cap
const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-

function validateAssessmentAttachment(
    base64?: string,
    mime?: string
): { base64: string | null; mime: string | null } {
    if (!base64 && !mime) {
        return { base64: null, mime: null };
    }
    if (!base64 || !mime) {
        throw new Error('Both attachment content and MIME type are required');
    }
    if (!ASSESSMENT_ALLOWED_MIMES.has(mime)) {
        throw new Error('Invalid attachment type. Allowed: PDF, PNG, JPEG, WEBP');
    }
    const stripped = base64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (!stripped) {
        throw new Error('Attachment content cannot be empty');
    }
    if (stripped.length > Math.ceil((ASSESSMENT_MAX_BYTES * 4) / 3) + 64) {
        throw new Error('Attachment exceeds maximum size of 2 MB');
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
        throw new Error('Invalid base64 attachment encoding');
    }
    const buf = Buffer.from(stripped, 'base64');
    if (buf.length === 0 || buf.length > ASSESSMENT_MAX_BYTES) {
        throw new Error('Attachment exceeds maximum size of 2 MB');
    }
    if (mime === 'application/pdf') {
        const isPdf = buf.length >= PDF_MAGIC_BYTES.length && PDF_MAGIC_BYTES.every((b, idx) => buf[idx] === b);
        if (!isPdf) {
            throw new Error('Attachment content does not match declared PDF type');
        }
    } else {
        const detected = detectMimeFromBytes(buf, false);
        if (detected !== mime) {
            throw new Error('Attachment content does not match declared image type');
        }
    }
    return { base64: stripped, mime };
}

export async function updateBookingStatus(
    bookingId: string,
    status: 'completed' | 'cancelled' | 'confirmed' | 'rescheduled' | 'did_not_attend' | 'pending' | 'signed_up'
) {
    const session = await requireTenantSession();

    if (!session?.user?.organisationId) {
        throw new Error('Unauthorized');
    }

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(userRole)) {
        throw new Error('Forbidden: You do not have permission to update booking status');
    }

    // Verify booking belongs to user's organisation
    const booking = await db.query.bookings.findFirst({
        where: eq(bookings.id, bookingId),
        with: {
            centre: true
        }
    });

    if (!booking) {
        throw new Error('Booking not found');
    }

    if (!booking.centre || booking.centre.organisationId !== session.user.organisationId) {
        throw new Error('Unauthorized access to this booking');
    }

    await assertCentreActive(booking.centre.id, session.user.organisationId);
    if (userRole !== 'ORG_OWNER') {
        if (!(await canUserAccessCentre(session.user.id as string, booking.centre.id))) {
            throw new Error('Unauthorized access to this booking');
        }
    }

    const now = new Date();
    const isTerminalOutcome =
        booking.enrolmentOutcome === 'signed_up' ||
        booking.enrolmentOutcome === 'did_not_sign_up';

    await db.update(bookings)
        .set({
            status: status,
            ...(status === 'did_not_attend' && !isTerminalOutcome ? { enrolmentOutcome: null } : {}),
            updatedAt: now
        })
        .where(and(eq(bookings.id, bookingId), eq(bookings.centreId, booking.centre.id)));

    if (status === 'did_not_attend') {
        await db.update(bookingAttendees)
            .set({
                attendanceStatus: 'no_show',
                attendanceMarkedAt: now,
                attendanceMarkedBy: session.user.id,
                updatedAt: now,
            })
            .where(and(eq(bookingAttendees.bookingId, bookingId), isNull(bookingAttendees.attendanceStatus)));
    } else if (status === 'completed') {
        await db.update(bookingAttendees)
            .set({
                attendanceStatus: 'present',
                attendanceMarkedAt: now,
                attendanceMarkedBy: session.user.id,
                updatedAt: now,
            })
            .where(and(eq(bookingAttendees.bookingId, bookingId), isNull(bookingAttendees.attendanceStatus)));

        await initializeBookingEnrolmentOutcomeOnCompletion(db, bookingId, {
            actorUserId: session.user.id,
        });
    }

    revalidatePath('/dashboard/bookings');
    revalidatePath(`/dashboard/bookings/${bookingId}`); // Revalidate specific booking page
    revalidatePath('/dashboard'); // Revalidate dashboard for Recent Students table
}

export async function rescheduleBooking(bookingId: string, newStartAt: string) {
    const session = await requireTenantSession();

    if (!session?.user?.organisationId) {
        throw new Error('Unauthorized');
    }

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER', 'FRONT_DESK'].includes(userRole)) {
        throw new Error('Forbidden: You do not have permission to reschedule bookings');
    }

    const startAtDate = new Date(newStartAt);
    if (isNaN(startAtDate.getTime())) {
        throw new Error('Invalid date');
    }

    const booking = await db.query.bookings.findFirst({
        where: eq(bookings.id, bookingId),
        with: {
            centre: true,
            attendees: true
        }
    });

    if (!booking) {
        throw new Error('Booking not found');
    }

    if (!booking.centre || booking.centre.organisationId !== session.user.organisationId) {
        throw new Error('Unauthorized access to this booking');
    }

    await assertCentreActive(booking.centre.id, session.user.organisationId);
    if (userRole !== 'ORG_OWNER') {
        if (!(await canUserAccessCentre(session.user.id as string, booking.centre.id))) {
            throw new Error('Unauthorized access to this booking');
        }
    }

    // Check availability (basic check - could reuse more robust logic from API but simple overlapping check is good here)
    // For now, assuming the client side fetched availability correctly, we just check for double bookings in the DB?
    // Actually, bookings has a unique constraint `unique_time_slot` on (centreId, modality, startAt).
    // So if we update, define modality as same.

    // We update startAt, status back to 'confirmed' (so it shows as scheduled), and reset attendee attendanceStatus for the new slot.
    try {
        const now = new Date();
        await db.update(bookings)
            .set({
                startAt: startAtDate,
                status: 'confirmed', // Set to confirmed so it appears as upcoming
                updatedAt: now
            })
            .where(and(eq(bookings.id, bookingId), eq(bookings.centreId, booking.centre.id)));

        await db.update(bookingAttendees)
            .set({
                attendanceStatus: null,
                attendanceMarkedAt: null,
                attendanceMarkedBy: null,
                checkInAt: null,
                checkOutAt: null,
                updatedAt: now,
            })
            .where(eq(bookingAttendees.bookingId, bookingId));
    } catch (e) {
        const code = e instanceof Error && 'code' in e ? (e as Error & { code?: unknown }).code : undefined;
        if (code === '23505') { // Postgres unique violation (double booking)
            throw new Error('This slot is already booked.');
        }
        throw e;
    }

    revalidatePath('/dashboard/bookings');
    revalidatePath(`/dashboard/bookings/${bookingId}`);
    revalidatePath('/dashboard');
}

export async function saveAssessmentFeedback(attendeeId: string, data: { notes?: string; score?: string; base64?: string; mime?: string }) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !['ORG_OWNER', 'MANAGER', 'FRONT_DESK', 'TUTOR'].includes(userRole)) {
        throw new Error('Unauthorized access');
    }

    const validatedAttachment = validateAssessmentAttachment(data.base64, data.mime);

    // Security check: verify attendee belongs to org
    const attendee = await db.query.bookingAttendees.findFirst({
        where: eq(bookingAttendees.id, attendeeId),
        with: {
            booking: {
                with: {
                    centre: true
                }
            }
        }
    });

    if (!attendee || !attendee.booking.centre || attendee.booking.centre.organisationId !== session.user.organisationId) {
        throw new Error('Unauthorized access');
    }

    await assertCentreActive(attendee.booking.centre.id, session.user.organisationId);
    if (userRole !== 'ORG_OWNER') {
        if (!(await canUserAccessCentre(session.user.id as string, attendee.booking.centre.id))) {
            throw new Error('Unauthorized access');
        }
    }

    await db.update(bookingAttendees)
        .set({
            feedbackNotes: data.notes || null,
            feedbackScore: data.score || null,
            feedbackAttachmentBase64: validatedAttachment.base64,
            feedbackAttachmentMime: validatedAttachment.mime,
            // If already SENT, keep SENT, otherwise DRAFT
            feedbackStatus: attendee.feedbackStatus === 'SENT' ? 'SENT' : 'DRAFT',
            updatedAt: new Date(),
        })
        .where(and(eq(bookingAttendees.id, attendeeId), eq(bookingAttendees.bookingId, attendee.bookingId)));

    revalidatePath(`/dashboard/bookings/${attendee.bookingId}`);
}

export async function sendAssessmentFeedback(attendeeId: string) {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');

    const userRole = (session.user as any).role as string | undefined;
    if (userRole && !['ORG_OWNER', 'MANAGER', 'FRONT_DESK', 'TUTOR'].includes(userRole)) {
        throw new Error('Unauthorized access');
    }

    const attendee = await db.query.bookingAttendees.findFirst({
        where: eq(bookingAttendees.id, attendeeId),
        with: {
            booking: {
                with: {
                    centre: true
                }
            },
            child: {
                with: {
                    parent: true
                }
            }
        }
    });

    if (!attendee || !attendee.booking.centre || attendee.booking.centre.organisationId !== session.user.organisationId) {
        throw new Error('Unauthorized access');
    }

    await assertCentreActive(attendee.booking.centre.id, session.user.organisationId);
    if (userRole !== 'ORG_OWNER') {
        if (!(await canUserAccessCentre(session.user.id as string, attendee.booking.centre.id))) {
            throw new Error('Unauthorized access');
        }
    }

    const parent = attendee.child?.parent;
    if (parent && parent.email) {
        const org = await db.query.organisations.findFirst({
            where: eq(organisations.id, session.user.organisationId)
        });

        await emailService.sendAssessmentFeedback({
            parentFirstName: parent.firstName,
            parentEmail: parent.email,
            childFirstName: attendee.child.firstName,
            childLastName: attendee.child.lastName,
            notes: attendee.feedbackNotes,
            score: attendee.feedbackScore,
            attachmentBase64: attendee.feedbackAttachmentBase64,
            attachmentMime: attendee.feedbackAttachmentMime,
            centreName: attendee.booking.centre.name,
            orgName: org?.name || 'SprintScale Club',
        });
    }

    await db.update(bookingAttendees)
        .set({
            feedbackStatus: 'SENT',
            feedbackSentAt: new Date(),
            updatedAt: new Date(),
        })
        .where(and(eq(bookingAttendees.id, attendeeId), eq(bookingAttendees.bookingId, attendee.bookingId)));

    revalidatePath(`/dashboard/bookings/${attendee.bookingId}`);
}

export async function markAttendeeAttendance(params: {
    bookingId?: string | null;
    attendeeId?: string | null;
    status: AttendanceStatus | 'check_out' | null;
    note?: string | null;
    lateMinutes?: number | null;
    childId?: string;
    dateStr?: string;
    sessionTime?: string;
    centreId?: string;
}) {
    const session = await requireTenantSession();
    if (!session?.user?.id || !session.user.organisationId) {
        throw new Error('Unauthorized');
    }

    const { bookingId, attendeeId, status, note, lateMinutes, childId, dateStr, sessionTime, centreId } = params;

    // 'check_out' is a UI-only pseudo-status: it sets checkOutAt but the persisted
    // attendanceStatus stays 'present' (the DB enum has no 'check_out' value).
    const finalStatus = status === 'check_out' ? 'present' : status;

    const hasBooking = bookingId && !bookingId.startsWith('temp-');

    if (hasBooking) {
        // Verify booking belongs to user's organisation
        const booking = await db.query.bookings.findFirst({
            where: eq(bookings.id, bookingId!),
            with: {
                centre: true,
                attendees: true
            }
        });

        if (!booking || !booking.centre || booking.centre.organisationId !== session.user.organisationId) {
            throw new Error('Unauthorized access to this booking');
        }

        if (!(await canUserAccessCentre(session.user.id as string, booking.centre.id))) {
            throw new Error('Unauthorized access to this booking');
        }

        const attendeeExists = booking.attendees.some(a => a.id === attendeeId);
        if (!attendeeExists) {
            throw new Error('Attendee not found in this booking');
        }

        const updateFields: AttendeeUpdateFields = {
            attendanceStatus: finalStatus,
            attendanceNote: note || null,
            lateMinutes: lateMinutes || null,
            attendanceMarkedAt: new Date(),
            attendanceMarkedBy: session.user.id,
            updatedAt: new Date()
        };

        if (status === 'check_out') {
            updateFields.checkOutAt = new Date();
        } else if (status === 'present' || status === 'late') {
            updateFields.checkInAt = new Date();
        }

        // 1. Update the per-child attendance record with audit trail
        await db.update(bookingAttendees)
            .set(updateFields)
            .where(eq(bookingAttendees.id, attendeeId!));

        // 2. If all attendees now have attendance recorded:
        //    - If at least one is 'present' | 'late', initializeBookingEnrolmentOutcomeOnCompletion transitions status = 'completed'
        //    - If all are 'no_show' | 'absent' | 'excused', transition bookings.status = 'did_not_attend'
        const updatedAttendees = booking.attendees.map(a =>
            a.id === attendeeId ? { ...a, attendanceStatus: finalStatus } : a
        );
        const allAttendeesMarked =
            updatedAttendees.length > 0 &&
            updatedAttendees.every(a => Boolean(a.attendanceStatus));
        const allAttendeesDidNotAttend =
            allAttendeesMarked &&
            updatedAttendees.every(a =>
                ['no_show', 'absent', 'excused'].includes(a.attendanceStatus as string)
            );

        if (allAttendeesDidNotAttend) {
            const isTerminalOutcome =
                booking.enrolmentOutcome === 'signed_up' ||
                booking.enrolmentOutcome === 'did_not_sign_up';
            await db.update(bookings)
                .set({
                    status: 'did_not_attend',
                    ...(!isTerminalOutcome ? { enrolmentOutcome: null } : {}),
                    updatedAt: new Date(),
                })
                .where(eq(bookings.id, bookingId!));
        } else {
            await initializeBookingEnrolmentOutcomeOnCompletion(db, bookingId!, {
                checkAllAttendeesMarked: true,
                actorUserId: session.user.id,
            });
        }

        revalidatePath(`/dashboard/bookings/${bookingId}`);
        revalidatePath('/dashboard/bookings');
        revalidatePath('/dashboard/attendance');
        revalidatePath('/dashboard');
        
        return { bookingId, attendeeId };
    } else {
        // We need to create a new booking on demand
        if (!childId || !dateStr || !sessionTime || !centreId) {
            throw new Error('Missing parameters to create on-demand booking');
        }

        const orgId = session.user.organisationId;
        if (!orgId) {
            throw new Error('Unauthorized');
        }

        // Verify child belongs to organisation
        const child = await db.query.children.findFirst({
            where: eq(children.id, childId),
        });

        if (!child || child.organisationId !== orgId) {
            throw new Error('Child not found or unauthorized');
        }

        if (!(await canUserAccessCentre(session.user.id, centreId))) {
            throw new Error('Centre not found or unauthorized');
        }

        // Form startAt date in centre timezone (Europe/London)
        const startAt = parseInTimezone(dateStr, sessionTime, DEFAULT_TIMEZONE);

        const result = await db.transaction(async (tx) => {
            // Check if booking already exists for today/time slot for this specific parent/family
            const existingBooking = await tx.query.bookings.findFirst({
                where: and(
                    eq(bookings.centreId, centreId),
                    eq(bookings.startAt, startAt),
                    eq(bookings.parentId, child.parentId)
                ),
                with: {
                    attendees: true
                }
            });

            let finalBookingId: string;
            let finalAttendeeId: string;

            if (existingBooking) {
                finalBookingId = existingBooking.id;
                const existingAttendee = existingBooking.attendees.find(a => a.childId === childId);
                if (existingAttendee) {
                    finalAttendeeId = existingAttendee.id;
                    const onDemandUpdateFields: AttendeeUpdateFields = {
                        attendanceStatus: finalStatus,
                        attendanceNote: note || null,
                        lateMinutes: lateMinutes || null,
                        attendanceMarkedAt: new Date(),
                        attendanceMarkedBy: session.user.id,
                        updatedAt: new Date()
                    };
                    if (status === 'check_out') {
                        onDemandUpdateFields.checkOutAt = new Date();
                    } else if (status === 'present' || status === 'late') {
                        onDemandUpdateFields.checkInAt = new Date();
                    }
                    await tx.update(bookingAttendees)
                        .set(onDemandUpdateFields)
                        .where(eq(bookingAttendees.id, finalAttendeeId));
                } else {
                    const [newAtt] = await tx.insert(bookingAttendees).values({
                        bookingId: finalBookingId,
                        childId: childId,
                        attendanceStatus: finalStatus,
                        attendanceNote: note || null,
                        lateMinutes: lateMinutes || null,
                        attendanceMarkedAt: new Date(),
                        attendanceMarkedBy: session.user.id,
                        checkInAt: (status === 'present' || status === 'late') ? new Date() : null,
                        checkOutAt: status === 'check_out' ? new Date() : null,
                    }).returning();
                    finalAttendeeId = newAtt.id;
                }
            } else {
                const code = Date.now().toString(36).toUpperCase();
                const magicLinkToken = `${code}-${Math.random().toString(36).slice(2)}`;

                // Create Booking with atomic handling of concurrent check-ins
                const [newBooking] = await tx.insert(bookings).values({
                    centreId: centreId,
                    parentId: child.parentId,
                    startAt: startAt,
                    duration: 180, // Default 3 hours
                    status: 'confirmed',
                    modality: 'in_person',
                    confirmationCode: code,
                    magicLinkToken,
                    communicationsConsent: false,
                })
                .onConflictDoNothing({
                    target: [bookings.centreId, bookings.modality, bookings.startAt, bookings.parentId]
                })
                .returning();

                if (newBooking) {
                    finalBookingId = newBooking.id;
                } else {
                    // Conflicted! Query for the concurrently-inserted booking
                    const conflictedBooking = await tx.query.bookings.findFirst({
                        where: and(
                            eq(bookings.centreId, centreId),
                            eq(bookings.startAt, startAt),
                            eq(bookings.parentId, child.parentId)
                        )
                    });
                    if (!conflictedBooking) {
                        throw new Error('Failed to resolve or create booking due to concurrency conflict.');
                    }
                    finalBookingId = conflictedBooking.id;
                }

                // Check if the attendee record was also created concurrently
                const existingAtt = await tx.query.bookingAttendees.findFirst({
                    where: and(
                        eq(bookingAttendees.bookingId, finalBookingId),
                        eq(bookingAttendees.childId, childId)
                    )
                });

                if (existingAtt) {
                    finalAttendeeId = existingAtt.id;
                    const concurrentUpdateFields: AttendeeUpdateFields = {
                        attendanceStatus: finalStatus,
                        attendanceNote: note || null,
                        lateMinutes: lateMinutes || null,
                        attendanceMarkedAt: new Date(),
                        attendanceMarkedBy: session.user.id,
                        updatedAt: new Date()
                    };
                    if (status === 'check_out') {
                        concurrentUpdateFields.checkOutAt = new Date();
                    } else if (status === 'present' || status === 'late') {
                        concurrentUpdateFields.checkInAt = new Date();
                    }
                    await tx.update(bookingAttendees)
                        .set(concurrentUpdateFields)
                        .where(eq(bookingAttendees.id, finalAttendeeId));
                } else {
                    // Create Booking Attendee
                    const [newAtt] = await tx.insert(bookingAttendees).values({
                        bookingId: finalBookingId,
                        childId: childId,
                        attendanceStatus: finalStatus,
                        attendanceNote: note || null,
                        lateMinutes: lateMinutes || null,
                        attendanceMarkedAt: new Date(),
                        attendanceMarkedBy: session.user.id,
                        checkInAt: (status === 'present' || status === 'late') ? new Date() : null,
                        checkOutAt: status === 'check_out' ? new Date() : null,
                    }).returning();
                    finalAttendeeId = newAtt.id;
                }
            }

            await initializeBookingEnrolmentOutcomeOnCompletion(tx, finalBookingId, {
                checkAllAttendeesMarked: true,
                actorUserId: session.user.id,
            });

            return { bookingId: finalBookingId, attendeeId: finalAttendeeId };
        });

        revalidatePath('/dashboard/attendance');
        revalidatePath('/dashboard/bookings');
        revalidatePath('/dashboard');
        return result;
    }
}

/**
 * Milestone 3I, O.1/O.2: this is Reports' bookings-CSV-export data source
 * (its only caller is src/app/dashboard/reports/ReportsClient.tsx — grep
 * verified). It previously blocked only TUTOR — unlike the Reports *page*,
 * which also redirects FRONT_DESK away — and this being a server action
 * means it is independently callable regardless of the page-level redirect.
 * It also had no centre scoping at all (org-gated only), unlike the frozen
 * Bookings list page (src/app/dashboard/bookings/page.tsx:166-172), which
 * always restricts its own "all centres" view to the caller's accessible
 * centres. Both fixed narrowly to match those two established precedents;
 * this function's own callers and behaviour are otherwise unchanged. See
 * project-notes/milestone-3i-reports-audit.md, O.1/O.2.
 */
export async function getExportData() {
    const session = await requireTenantSession();
    if (!session?.user?.organisationId) throw new Error('Unauthorized');

    // Only Owner/Manager may export reports (Tutor and Front Desk cannot)
    const exportRole = (session.user as any).role;
    if (exportRole === 'TUTOR' || exportRole === 'FRONT_DESK') {
        throw new Error('Forbidden: only Owner/Manager may export reports');
    }

    const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
    if (accessibleCentreIds.length === 0) return [];

    return await db
        .select({
            bookingId: bookings.id,
            startAt: bookings.startAt,
            status: bookings.status,
            childFirstName: children.firstName,
            childLastName: children.lastName,
            parentEmail: parents.email,
            centreName: centres.name,
            feedbackStatus: bookingAttendees.feedbackStatus,
            feedbackScore: bookingAttendees.feedbackScore,
            attendanceStatus: bookingAttendees.attendanceStatus,
        })
        .from(bookings)
        .innerJoin(bookingAttendees, eq(bookings.id, bookingAttendees.bookingId))
        .innerJoin(children, eq(bookingAttendees.childId, children.id))
        .innerJoin(parents, eq(children.parentId, parents.id))
        .innerJoin(centres, eq(bookings.centreId, centres.id))
        .where(and(
            eq(centres.organisationId, session.user.organisationId),
            inArray(bookings.centreId, accessibleCentreIds),
        ))
        .orderBy(desc(bookings.startAt));
}

export async function registerWalkInChild(params: {
    centreId: string;
    dateStr: string; // YYYY-MM-DD
    childFirstName: string;
    childLastName: string;
    schoolYear: string;
    dateOfBirth?: string; // YYYY-MM-DD, optional but captured if parent fills it in
    parentFirstName: string;
    parentLastName: string;
    parentEmail: string;
    parentPhone?: string;
    sessionTime: string; // e.g. "15:30"
}) {
    const session = await requireTenantSession();
    const orgId = session?.user?.organisationId;
    if (!session?.user?.id || !orgId) {
        throw new Error('Unauthorized');
    }

    const {
        centreId,
        dateStr,
        childFirstName,
        childLastName,
        schoolYear,
        dateOfBirth,
        parentFirstName,
        parentLastName,
        parentEmail,
        parentPhone,
        sessionTime,
    } = params;

    // 1. Verify centre belongs to user's organisation
    const targetCentre = await db.query.centres.findFirst({
        where: and(eq(centres.id, centreId), eq(centres.organisationId, orgId)),
    });

    if (!targetCentre) {
        throw new Error('Centre not found or unauthorized');
    }

    if (!(await canUserAccessCentre(session.user.id, centreId))) {
        throw new Error('Centre not found or unauthorized');
    }

    // 2. Perform operations in a transaction for integrity
    await db.transaction(async (tx) => {
        // Resolve or create parent
        const resolvedParent = await resolveOrCreateParent(tx, {
            firstName: parentFirstName,
            lastName: parentLastName,
            email: parentEmail,
            phone: parentPhone || null,
        }, orgId);
        const pId = resolvedParent.id;

        // Resolve or create child
        const child = await resolveOrCreateChild(tx, {
            firstName: childFirstName,
            lastName: childLastName,
            parentId: pId,
            organisationId: orgId,
            centreId: centreId,
            schoolYear: normalizeSchoolYear(schoolYear),
            dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
        });

        // Calculate booking start time in centre timezone (Europe/London)
        // dateStr is YYYY-MM-DD, sessionTime is HH:MM
        const startAt = parseInTimezone(dateStr, sessionTime, DEFAULT_TIMEZONE);

        const code = Date.now().toString(36).toUpperCase();
        const magicLinkToken = `${code}-${Math.random().toString(36).slice(2)}`;

        // Reuse existing booking for this family/slot if a sibling already checked in, or create a new one
        let bookingId: string;
        const [newBooking] = await tx.insert(bookings).values({
            centreId: centreId,
            parentId: pId,
            startAt: startAt,
            duration: 180, // Default duration 3 hours (after-school slot)
            status: 'confirmed',
            modality: 'in_person',
            confirmationCode: code,
            magicLinkToken,
            communicationsConsent: false,
        })
        .onConflictDoNothing({
            target: [bookings.centreId, bookings.modality, bookings.startAt, bookings.parentId]
        })
        .returning();

        if (newBooking) {
            bookingId = newBooking.id;
        } else {
            const existingBooking = await tx.query.bookings.findFirst({
                where: and(
                    eq(bookings.centreId, centreId),
                    eq(bookings.modality, 'in_person'),
                    eq(bookings.startAt, startAt),
                    eq(bookings.parentId, pId)
                ),
            });
            if (!existingBooking) {
                throw new Error('Failed to resolve or create walk-in booking');
            }
            bookingId = existingBooking.id;
        }

        // Create or update Booking Attendee & automatically check in
        const now = new Date();
        const existingAttendee = await tx.query.bookingAttendees.findFirst({
            where: and(
                eq(bookingAttendees.bookingId, bookingId),
                eq(bookingAttendees.childId, child.id)
            ),
        });

        if (existingAttendee) {
            await tx.update(bookingAttendees)
                .set({
                    attendanceStatus: 'present',
                    checkInAt: now,
                    attendanceMarkedAt: now,
                    attendanceMarkedBy: session.user.id,
                    updatedAt: now,
                })
                .where(eq(bookingAttendees.id, existingAttendee.id));
        } else {
            await tx.insert(bookingAttendees).values({
                bookingId,
                childId: child.id,
                attendanceStatus: 'present',
                checkInAt: now,
                attendanceMarkedAt: now,
                attendanceMarkedBy: session.user.id,
            });
        }
    });

    revalidatePath('/dashboard/attendance');
    revalidatePath('/dashboard/kiosk');
    revalidatePath('/dashboard/bookings');
    revalidatePath('/dashboard');
}

export async function registerExistingChildWalkIn(params: {
    centreId: string;
    dateStr: string; // YYYY-MM-DD
    childId: string;
    sessionTime: string; // e.g. "15:30"
}) {
    const session = await requireTenantSession();
    const orgId = session?.user?.organisationId;
    if (!session?.user?.id || !orgId) {
        throw new Error('Unauthorized');
    }

    const { centreId, dateStr, childId, sessionTime } = params;

    // 1. Verify centre belongs to user's organisation
    const targetCentre = await db.query.centres.findFirst({
        where: and(eq(centres.id, centreId), eq(centres.organisationId, orgId)),
    });

    if (!targetCentre) {
        throw new Error('Centre not found or unauthorized');
    }

    if (!(await canUserAccessCentre(session.user.id, centreId))) {
        throw new Error('Centre not found or unauthorized');
    }

    // 2. Verify child belongs to user's organisation
    const targetChild = await db.query.children.findFirst({
        where: and(eq(children.id, childId), eq(children.organisationId, orgId)),
    });

    if (!targetChild) {
        throw new Error('Child not found or unauthorized');
    }

    // Calculate booking start time in centre timezone (Europe/London)
    const startAt = parseInTimezone(dateStr, sessionTime, DEFAULT_TIMEZONE);

    // 3. Perform operations inside a transaction
    await db.transaction(async (tx) => {
        const code = Date.now().toString(36).toUpperCase();
        const magicLinkToken = `${code}-${Math.random().toString(36).slice(2)}`;

        // Reuse existing booking for this family/slot if a sibling already has a booking, or create a new one
        let bookingId: string;
        const [newBooking] = await tx.insert(bookings).values({
            centreId: centreId,
            parentId: targetChild.parentId,
            startAt: startAt,
            duration: 180, // Default duration 3 hours (after-school slot)
            status: 'confirmed',
            modality: 'in_person',
            confirmationCode: code,
            magicLinkToken,
            communicationsConsent: false,
        })
        .onConflictDoNothing({
            target: [bookings.centreId, bookings.modality, bookings.startAt, bookings.parentId]
        })
        .returning();

        if (newBooking) {
            bookingId = newBooking.id;
        } else {
            const existingBooking = await tx.query.bookings.findFirst({
                where: and(
                    eq(bookings.centreId, centreId),
                    eq(bookings.modality, 'in_person'),
                    eq(bookings.startAt, startAt),
                    eq(bookings.parentId, targetChild.parentId)
                ),
            });
            if (!existingBooking) {
                throw new Error('Failed to resolve or create walk-in booking');
            }
            bookingId = existingBooking.id;
        }

        const now = new Date();
        const existingAttendee = await tx.query.bookingAttendees.findFirst({
            where: and(
                eq(bookingAttendees.bookingId, bookingId),
                eq(bookingAttendees.childId, targetChild.id)
            ),
        });

        if (existingAttendee) {
            await tx.update(bookingAttendees)
                .set({
                    attendanceStatus: 'present',
                    checkInAt: now,
                    attendanceMarkedAt: now,
                    attendanceMarkedBy: session.user.id,
                    updatedAt: now,
                })
                .where(eq(bookingAttendees.id, existingAttendee.id));
        } else {
            await tx.insert(bookingAttendees).values({
                bookingId,
                childId: targetChild.id,
                attendanceStatus: 'present',
                checkInAt: now,
                attendanceMarkedAt: now,
                attendanceMarkedBy: session.user.id,
            });
        }
    });

    revalidatePath('/dashboard/attendance');
    revalidatePath('/dashboard/kiosk');
    revalidatePath('/dashboard/bookings');
    revalidatePath('/dashboard');
}
