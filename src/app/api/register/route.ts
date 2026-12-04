import { logger } from '@/lib/logger';
import { getPrefillJwtSecret } from '@/lib/prefill-token';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { getApiSession } from '@/lib/session';
import { db } from '@/db';
import {
    organisations, parents, children, centres,
    registrations, registrationChildren, registrationParents,
    authorisedCollectors as authorisedCollectorsTable,
    bookings,
} from '@/db/schema';
import { eq, and, ilike, inArray, sql, isNull } from 'drizzle-orm';
import { emailService } from '@/lib/services/email';
import { getUserAccessibleCentreIds } from '@/lib/permissions';
import { resolveOrCreateParent, resolveOrCreateChild } from '@/lib/services/crm';
import { resolveBookingForRegistration } from '@/lib/services/booking-outcome-sync';
import { z } from 'zod';
import { apiRateLimit, checkRateLimit, getClientIP } from '@/lib/rate-limit';
import { notifyOwners } from '@/lib/db-notifications';
import { isValidUuid } from '@/lib/uuid';

// Helper: treat empty strings as null and trim strings so fields and emails handle leading/trailing whitespace
const emptyToNull = (v: unknown) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v);

const registerSchema = z.object({
    orgSlug: z.string().min(1).max(100),
    prefillToken: z.preprocess(emptyToNull, z.string().optional().nullable()),
    centreId: z.preprocess(emptyToNull, z.string().uuid().optional().nullable()),
    bookingId: z.preprocess(emptyToNull, z.string().uuid().optional().nullable()),
    startDate: z.preprocess(
        (v) => {
            if (!v || v === '') return null;
            // date picker gives YYYY-MM-DD — convert to full ISO datetime
            if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
                return v + 'T00:00:00.000Z';
            }
            return v;
        },
        z.string().datetime({ offset: true }).optional().nullable()
    ),
    termsAgreed: z.literal(true, { message: 'You must agree to the terms' }),
    parentSignature: z.preprocess(emptyToNull, z.string().optional().nullable()),
    children: z.array(z.object({
        childId: z.preprocess(emptyToNull, z.string().uuid().optional().nullable()),
        firstName: z.string().min(1).max(100),
        lastName: z.string().min(1).max(100),
        dateOfBirth: z.preprocess(emptyToNull, z.string().optional().nullable()),
        schoolYear: z.preprocess(emptyToNull, z.string().max(10).optional().nullable()),
        sessions: z.array(z.string()).optional(),
        allergies: z.array(z.string()).optional(),
        dietaryRequirements: z.preprocess(emptyToNull, z.string().max(500).optional().nullable()),
        medicalConditions: z.preprocess(emptyToNull, z.string().max(500).optional().nullable()),
        medicationNotes: z.preprocess(emptyToNull, z.string().max(1000).optional().nullable()),
        gpName: z.preprocess(emptyToNull, z.string().max(255).optional().nullable()),
        gpPhone: z.preprocess(emptyToNull, z.string().max(50).optional().nullable()),
        senDetails: z.preprocess(emptyToNull, z.string().max(1000).optional().nullable()),
        photoConsent: z.boolean().optional(),
        sunCreamConsent: z.boolean().optional(),
        firstAidConsent: z.boolean().optional(),
    })).min(1),
    parents: z.array(z.object({
        parentId: z.preprocess(emptyToNull, z.string().uuid().optional().nullable()),
        firstName: z.string().min(1).max(100),
        lastName: z.string().min(1).max(100),
        // Email: empty string -> null (avoids .email() failing on "")
        email: z.preprocess(emptyToNull, z.string().email().max(255).optional().nullable()),
        // Phone max bumped to 30 to accommodate country codes like +44
        phone: z.preprocess(emptyToNull, z.string().max(30).optional().nullable()),
        relationship: z.preprocess(emptyToNull, z.string().max(50).optional().nullable()),
        addressLine1: z.preprocess(emptyToNull, z.string().max(255).optional().nullable()),
        addressLine2: z.preprocess(emptyToNull, z.string().max(255).optional().nullable()),
        city: z.preprocess(emptyToNull, z.string().max(100).optional().nullable()),
        postcode: z.preprocess(emptyToNull, z.string().max(20).optional().nullable()),
    })).min(1),
    authorisedCollectors: z.array(z.object({
        name: z.string().min(1).max(255),
        relationship: z.string().min(1).max(50),
        phone: z.string().min(1).max(30),
    })).optional(),
    emergencyContact: z.object({
        name: z.preprocess(emptyToNull, z.string().max(255).optional().nullable()),
        phone: z.preprocess(emptyToNull, z.string().max(30).optional().nullable()),
        relationship: z.preprocess(emptyToNull, z.string().max(50).optional().nullable()),
    }).optional(),
    funding: z.object({
        types: z.array(z.string()).optional(),
        other: z.preprocess(emptyToNull, z.string().max(500).optional().nullable()),
    }).optional(),
    specialNeeds: z.object({
        has: z.boolean(),
        details: z.preprocess(emptyToNull, z.string().max(5000).optional().nullable()),
    }).optional(),
});


export async function POST(req: NextRequest) {
    try {
        // Rate limit: protect against bulk spam registrations
        const ip = getClientIP(req);
        const rateLimitResult = await checkRateLimit(apiRateLimit, `register:${ip}`);
        if (!rateLimitResult.success) {
            if (rateLimitResult.status === 'unavailable') {
                return NextResponse.json(
                    { error: 'Registration service temporarily unavailable. Please try again later.' },
                    { status: 503 }
                );
            }
            return NextResponse.json(
                { error: 'Too many registration attempts. Please try again later.' },
                { status: 429 }
            );
        }

        let rawBody: unknown;
        try {
            rawBody = await req.json();
        } catch {
            return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
        }

        const parsed = registerSchema.safeParse(rawBody);
        if (!parsed.success) {
            const fieldErrors = parsed.error.flatten().fieldErrors;
            logger.error('[Registration] Validation errors:', JSON.stringify(fieldErrors, null, 2));
            return NextResponse.json(
                { error: 'Validation failed', details: fieldErrors },
                { status: 400 }
            );
        }

        const body = parsed.data;
        const {
            orgSlug,
            prefillToken,
            centreId,
            bookingId: submittedBookingId,
            startDate,
            children: submittedChildren,
            parents: submittedParents,
            emergencyContact,
            funding,
            specialNeeds,
            authorisedCollectors,
            termsAgreed,
            parentSignature,
        } = body;

        // Verify prefillToken if present
        let prefillParentId: string | null = null;
        let prefillCentreId: string | null = null;
        let prefillBookingId: string | null = null;
        let prefillChildIds: string[] = [];
        if (prefillToken) {
            const secret = getPrefillJwtSecret();
            try {
                const { jwtVerify } = await import('jose');
                const result = await jwtVerify(prefillToken, secret);
                prefillParentId = (result.payload.parentId as string) || null;
                prefillCentreId = (result.payload.centreId as string) || null;
                prefillBookingId = (result.payload.bookingId as string) || null;
                prefillChildIds = Array.isArray(result.payload.childIds) ? (result.payload.childIds as string[]) : [];
            } catch (err) {
                logger.error('[Registration API] Token verification failed:', err);
                return NextResponse.json(
                    { error: 'Invalid or expired registration token' },
                    { status: 400 }
                );
            }
        }

        // ── 1. Resolve organisation & enforce ACTIVE approval status ─────
        const org = await db.query.organisations.findFirst({
            where: eq(organisations.slug, orgSlug),
        });
        if (!org) {
            return NextResponse.json({ error: 'Organisation not found' }, { status: 404 });
        }
        if (org.approvalStatus !== 'ACTIVE') {
            return NextResponse.json({ error: 'Organisation is not active' }, { status: 403 });
        }

        // ── 2a. Reconcile and verify token claims against resolved org ──────
        // If a prefillParentId is provided, verify it belongs to this organisation and is not deleted
        if (prefillParentId) {
            const prefillParentRecord = await db.query.parents.findFirst({
                where: and(
                    eq(parents.id, prefillParentId),
                    eq(parents.organisationId, org.id),
                    isNull(parents.deletedAt)
                ),
                columns: { id: true },
            });
            if (!prefillParentRecord) {
                logger.warn('[Registration API] prefillParentId does not belong to resolved org or is deleted');
                return NextResponse.json(
                    { error: 'Parent record not found for this organisation' },
                    { status: 400 }
                );
            }
        }

        // If prefillChildIds are signed, verify all exist within this org, belong to this parent, and are not deleted
        if (prefillChildIds.length > 0) {
            const verifiedChildren = await db.query.children.findMany({
                where: and(
                    inArray(children.id, prefillChildIds),
                    eq(children.organisationId, org.id),
                    prefillParentId ? eq(children.parentId, prefillParentId) : undefined,
                    isNull(children.deletedAt)
                ),
                columns: { id: true },
            });
            if (verifiedChildren.length !== prefillChildIds.length) {
                logger.warn('[Registration API] One or more token childIds do not exist, belong to another tenant/parent, or are soft-deleted');
                return NextResponse.json(
                    { error: 'Child record not found for this organisation' },
                    { status: 400 }
                );
            }
        }

        // ── 2b. Validate centreId belongs to the resolved org (if supplied) ──
        let validatedCentreId: string | null = null;
        let centreName: string | null = null;
        const effectiveCentreId = centreId || prefillCentreId;

        if (prefillCentreId && centreId && centreId !== prefillCentreId) {
            return NextResponse.json(
                { error: 'Invalid centre: does not match registration invitation' },
                { status: 400 }
            );
        }

        if (effectiveCentreId) {
            const centre = await db.query.centres.findFirst({
                where: and(
                    eq(centres.id, effectiveCentreId),
                    eq(centres.organisationId, org.id),
                    isNull(centres.archivedAt)
                ),
                columns: { id: true, name: true },
            });
            if (!centre) {
                return NextResponse.json(
                    { error: 'Invalid centre: does not belong to this organisation' },
                    { status: 400 }
                );
            }
            validatedCentreId = centre.id;
            centreName = centre.name;
        }

        // ── 2c. Guard against unrelated child injection ───────────────────
        // Parents using a prefill link may add additional sibling children (!c.childId)
        // alongside the invited prefillChildIds, while any supplied childId must belong
        // to prefillChildIds and all invited prefillChildIds must remain present.
        if (prefillToken && prefillChildIds.length > 0) {
            const submittedWithId = submittedChildren.filter(c => Boolean(c.childId));
            if (submittedWithId.length > prefillChildIds.length) {
                return NextResponse.json(
                    { error: 'Submitted children exceed invitation scope' },
                    { status: 400 }
                );
            }
            const submittedChildIdSet = new Set<string>();
            for (const c of submittedChildren) {
                if (!c.childId) continue;
                if (!prefillChildIds.includes(c.childId)) {
                    return NextResponse.json(
                        { error: 'Unrelated child injection detected' },
                        { status: 400 }
                    );
                }
                if (submittedChildIdSet.has(c.childId)) {
                    return NextResponse.json(
                        { error: 'Duplicate child submission detected' },
                        { status: 400 }
                    );
                }
                submittedChildIdSet.add(c.childId);
            }
            const allInvitedPresent = prefillChildIds.every(id => submittedChildIdSet.has(id));
            if (!allInvitedPresent) {
                return NextResponse.json(
                    { error: 'Unrelated child injection detected' },
                    { status: 400 }
                );
            }
        }

        // ── 3 & 4. Concurrency Guard, Duplicate Detection & Record Creation ─────────
        let registration: any;
        const resolvedParents: { parentId: string; wasMatched: boolean; data: any }[] = [];

        const primarySubmittedParent = submittedParents?.[0];

        // Gather all target child identifiers (from token and submitted childIds)
        const targetChildIds: string[] = [
            ...prefillChildIds,
            ...(submittedChildren ?? []).map((c: any) => c.childId).filter((cid: any): cid is string => Boolean(cid)),
        ];
        // Deduplicate and sort deterministically to prevent advisory lock deadlocks
        const sortedUniqueChildIds = Array.from(new Set(targetChildIds)).sort();

        const txResult = await db.transaction(async (tx) => {
            // ── Concurrency Guard: Advisory Locks on Stable Authoritative Identifiers ──
            // 1. Lock on parent identity if known from prefill token
            if (prefillParentId) {
                const parentLockKey = `reg_submit_parent_${org.id}_${prefillParentId}`;
                await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${parentLockKey}))`);
            }

            // 2. Lock on each target child record deterministically
            for (const cid of sortedUniqueChildIds) {
                const childLockKey = `reg_submit_child_${org.id}_${cid}`;
                await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${childLockKey}))`);
            }

            // 3. Lock on primary parent email for organic submissions without prefill token
            if (!prefillParentId && primarySubmittedParent?.email) {
                const emailLockKey = `reg_submit_${org.id}_${primarySubmittedParent.email.trim().toLowerCase()}`;
                await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${emailLockKey}))`);
            }

            // ── Duplicate Detection ──────────────────────────────────────────────────
            // Check A: Stable Child Record Identity (Protects against replay across mutable parent email/phone/name)
            if (sortedUniqueChildIds.length > 0) {
                const existingActiveChildren = await tx
                    .select({
                        registrationId: registrations.id,
                        childId: registrationChildren.childId,
                    })
                    .from(registrationChildren)
                    .innerJoin(registrations, and(
                        eq(registrations.id, registrationChildren.registrationId),
                        eq(registrations.organisationId, org.id)
                    ))
                    .where(and(
                        inArray(registrationChildren.childId, sortedUniqueChildIds),
                        inArray(registrations.status, ['awaiting_confirmation', 'signed_up', 'pending'])
                    ))
                    .limit(1);

                if (existingActiveChildren.length > 0) {
                    return {
                        isDuplicate: true,
                        error: 'A registration for this child already exists. Please contact the centre if you need to make changes.',
                    };
                }
            }

            // Check B: Stable Parent Record Identity + Child Names (for prefillParentId)
            if (prefillParentId) {
                const existingParentRegs = await tx
                    .select({ registrationId: registrations.id })
                    .from(registrationParents)
                    .innerJoin(registrations, and(
                        eq(registrations.id, registrationParents.registrationId),
                        eq(registrations.organisationId, org.id)
                    ))
                    .where(and(
                        eq(registrationParents.parentId, prefillParentId),
                        inArray(registrations.status, ['awaiting_confirmation', 'signed_up', 'pending'])
                    ));

                if (existingParentRegs.length > 0) {
                    const regIds = existingParentRegs.map(r => r.registrationId);
                    const existingRegChildren = await tx
                        .select({
                            firstName: registrationChildren.submittedFirstName,
                            lastName: registrationChildren.submittedLastName,
                        })
                        .from(registrationChildren)
                        .where(inArray(registrationChildren.registrationId, regIds));

                    const submittedNames = (submittedChildren ?? []).map((c: any) =>
                        `${(c.firstName ?? '').trim().toLowerCase()} ${(c.lastName ?? '').trim().toLowerCase()}`
                    );
                    const existingNames = existingRegChildren.map(c =>
                        `${c.firstName.trim().toLowerCase()} ${c.lastName.trim().toLowerCase()}`
                    );
                    const overlap = submittedNames.some(n => existingNames.includes(n));
                    if (overlap) {
                        return {
                            isDuplicate: true,
                            error: 'A registration for this child already exists. Please contact the centre if you need to make changes.',
                        };
                    }
                }
            }

            // Check C: Fallback for Organic Submissions by Parent Email + Child First Name
            if (primarySubmittedParent?.email) {
                const existingRegParents = await tx
                    .select({ registrationId: registrations.id })
                    .from(registrationParents)
                    .innerJoin(registrations, and(
                        eq(registrations.id, registrationParents.registrationId),
                        eq(registrations.organisationId, org.id)
                    ))
                    .where(and(
                        ilike(registrationParents.submittedEmail, primarySubmittedParent.email.trim()),
                        inArray(registrations.status, ['awaiting_confirmation', 'signed_up', 'pending'])
                    ))
                    .limit(10);

                if (existingRegParents.length > 0) {
                    const regIds = existingRegParents.map(r => r.registrationId);
                    const existingRegChildren = await tx
                        .select({
                            firstName: registrationChildren.submittedFirstName,
                        })
                        .from(registrationChildren)
                        .where(inArray(registrationChildren.registrationId, regIds));

                    const submittedNames = (submittedChildren ?? []).map((c: any) =>
                        c.firstName?.toLowerCase().trim()
                    );
                    const existingNames = existingRegChildren.map(c =>
                        c.firstName.toLowerCase().trim()
                    );
                    const overlap = submittedNames.some((n: string) => existingNames.includes(n));
                    if (overlap) {
                        return {
                            isDuplicate: true,
                            error: 'A registration for this child already exists. Please contact the centre if you need to make changes.',
                        };
                    }
                }
            }

            const [reg] = await tx.insert(registrations).values({
                organisationId: org.id,
                centreId: validatedCentreId,
                status: 'awaiting_confirmation',
                startDate: startDate ? new Date(startDate) : null,
                fundingTypes: funding?.types ?? [],
                fundingOther: funding?.other ?? null,
                hasSpecialNeeds: specialNeeds?.has ?? false,
                specialNeedsDetails: specialNeeds?.details ?? null,
                emergencyContactName: emergencyContact?.name ?? null,
                emergencyContactPhone: emergencyContact?.phone ?? null,
                emergencyContactRelationship: emergencyContact?.relationship ?? null,
                termsAgreed: termsAgreed ?? false,
                parentSignature: parentSignature ?? null,
            }).returning();
            
            registration = reg;

            for (let idx = 0; idx < submittedParents.length; idx++) {
                const p = submittedParents[idx];
                let matched = false;
                let parentId: string;
 
                // If this is the primary parent and we have a verified prefillParentId, use it directly with verified authority
                if (idx === 0 && prefillParentId) {
                    matched = true;
                    parentId = prefillParentId;

                    // Update parent details with verified token authority
                    await tx.update(parents).set({
                        firstName: p.firstName,
                        lastName: p.lastName,
                        phone: p.phone || null,
                        email: p.email || null,
                        relationship: (p.relationship ?? null) as any,
                        addressLine1: p.addressLine1 || null,
                        addressLine2: p.addressLine2 || null,
                        city: p.city || null,
                        postcode: p.postcode || null,
                        updatedAt: new Date(),
                    }).where(eq(parents.id, parentId));
                } else if (p.email) {
                    const existingBefore = await tx.query.parents.findFirst({
                        where: and(
                            ilike(parents.email, p.email.trim()),
                            eq(parents.organisationId, org.id)
                        ),
                        columns: { id: true }
                    });
                    matched = !!existingBefore;
 
                    // Unauthenticated/anonymous parent matching must NOT mutate existing parent record
                    const resolvedParent = await resolveOrCreateParent(tx, {
                        firstName: p.firstName,
                        lastName: p.lastName,
                        email: p.email,
                        phone: p.phone,
                        relationship: p.relationship,
                        addressLine1: p.addressLine1,
                        addressLine2: p.addressLine2,
                        city: p.city,
                        postcode: p.postcode,
                    }, org.id, { allowUpdate: false });
                    parentId = resolvedParent.id;
                } else {
                    const [newParent] = await tx.insert(parents).values({
                        firstName: p.firstName,
                        lastName: p.lastName,
                        email: null,
                        phone: p.phone,
                        organisationId: org.id,
                        preferredContact: 'phone',
                        relationship: (p.relationship ?? null) as any,
                    }).returning();
                    parentId = newParent.id;
                }
 
                resolvedParents.push({ parentId, wasMatched: matched, data: p });
 
                await tx.insert(registrationParents).values({
                    registrationId: reg.id,
                    parentId,
                    isPrimary: resolvedParents.length === 1,
                    submittedFirstName: p.firstName,
                    submittedLastName: p.lastName,
                    submittedEmail: p.email ?? null,
                    submittedPhone: p.phone ?? null,
                    submittedRelationship: p.relationship ?? null,
                    wasMatched: matched,
                });
            }
            // ── 4. Process each child — match or create ──────────────────────


            const primaryParentId = resolvedParents[0]?.parentId;
            const resolvedChildIds: string[] = [];
 
            for (const c of submittedChildren) {
                let childMatched = false;
                let childId: string | null = null;
                const isAuthorizedChild = Boolean(
                    prefillToken &&
                    c.childId &&
                    prefillChildIds.includes(c.childId)
                );
 
                let canUpdateChild = isAuthorizedChild;
                if (c.firstName && c.lastName && primaryParentId) {
                    let existing: { id: string; isRegistered?: boolean | null; registeredAt?: Date | null } | undefined;
                    if (c.childId) {
                        existing = await tx.query.children.findFirst({
                            where: and(
                                eq(children.id, c.childId),
                                eq(children.parentId, primaryParentId)
                            ),
                            columns: { id: true, isRegistered: true, registeredAt: true }
                        });
                    } else {
                        existing = await tx.query.children.findFirst({
                            where: and(
                                ilike(children.firstName, c.firstName.trim()),
                                ilike(children.lastName, c.lastName.trim()),
                                eq(children.parentId, primaryParentId)
                            ),
                            columns: { id: true, isRegistered: true, registeredAt: true }
                        });
                    }
                    childMatched = !!existing;
                    const existingChildIsAlreadyEnrolled = Boolean(existing?.isRegistered || existing?.registeredAt);
                    canUpdateChild = isAuthorizedChild || !existingChildIsAlreadyEnrolled;
 
                    const child = await resolveOrCreateChild(tx, {
                        id: isAuthorizedChild ? c.childId : (existing?.id || null),
                        firstName: c.firstName,
                        lastName: c.lastName,
                        parentId: primaryParentId,
                        organisationId: org.id,
                        centreId: validatedCentreId,
                        dateOfBirth: c.dateOfBirth ? new Date(c.dateOfBirth) : null,
                        schoolYear: c.schoolYear || 'Unknown',
                        notes: specialNeeds?.details || null,
                        sessions: (c.sessions?.length ?? 0) > 0 ? c.sessions : null,
                        systemNoteContent: specialNeeds?.details ? `Special Needs (from Registration): ${specialNeeds.details}` : null,
                        allergies: c.allergies,
                        dietaryRequirements: c.dietaryRequirements,
                        medicalConditions: c.medicalConditions,
                        medicationNotes: c.medicationNotes,
                        gpName: c.gpName,
                        gpPhone: c.gpPhone,
                        senDetails: c.senDetails,
                        photoConsent: c.photoConsent,
                        sunCreamConsent: c.sunCreamConsent,
                        firstAidConsent: c.firstAidConsent,
                    }, { allowUpdate: canUpdateChild });
                    childId = child.id;
                    if (childId) resolvedChildIds.push(childId);
                }
 
                await tx.insert(registrationChildren).values({
                    registrationId: reg.id,
                    childId,
                    submittedFirstName: c.firstName,
                    submittedLastName: c.lastName,
                    submittedDateOfBirth: c.dateOfBirth ? new Date(c.dateOfBirth) : null,
                    submittedSchoolYear: c.schoolYear ?? null,
                    submittedSessions: (c.sessions?.length ?? 0) > 0 ? c.sessions : null,
                    wasMatched: childMatched,
                });

                // ── 4.5 Save authorised collectors for this child ─────────────
                // Only mutate authorised collectors if this is a newly created child, not yet enrolled, or caller has verified token authority!
                // Anonymous submissions matching an already-enrolled child MUST NOT delete or replace existing authorised collectors.
                if (childId && authorisedCollectors?.length && (!childMatched || canUpdateChild)) {
                    await tx.delete(authorisedCollectorsTable).where(eq(authorisedCollectorsTable.childId, childId));
                    for (const collector of authorisedCollectors) {
                        await tx.insert(authorisedCollectorsTable).values({
                            organisationId: org.id,
                            childId,
                            name: collector.name,
                            relationship: collector.relationship,
                            phone: collector.phone,
                        });
                    }
                }

            }

            // ── 4.6 Link registration <-> booking (explicit or auto-resolved) ──
            const resolvedBookingId = await resolveBookingForRegistration(tx, {
                organisationId: org.id,
                centreId: validatedCentreId,
                parentId: primaryParentId,
                childIds: resolvedChildIds,
                childNames: submittedChildren.map((c: any) => ({
                    firstName: c.firstName,
                    lastName: c.lastName,
                })),
                explicitBookingId: submittedBookingId || prefillBookingId || null,
            });

            if (resolvedBookingId && reg?.id) {
                await tx
                    .update(registrations)
                    .set({ bookingId: resolvedBookingId, updatedAt: new Date() })
                    .where(eq(registrations.id, reg.id));

                await tx
                    .update(bookings)
                    .set({
                        linkedRegistrationId: reg.id,
                        updatedAt: new Date(),
                    })
                    .where(eq(bookings.id, resolvedBookingId));
            }

            return { isDuplicate: false };
        });

        if (txResult?.isDuplicate) {
            return NextResponse.json(
                {
                    duplicate: true,
                    error: txResult.error || 'A registration for this child already exists. Please contact the centre if you need to make changes.',
                },
                { status: 409 }
            );
        }

        // ── 5. Send confirmation email to primary parent ─────────────────
        const primaryParent = submittedParents[0];
        if (primaryParent?.email) {
            await emailService.sendRegistrationConfirmation({
                orgName: centreName || org.name,
                centreName,
                startDate: startDate ? new Date(startDate) : null,
                parents: submittedParents.map((p: any) => ({
                    firstName: p.firstName,
                    lastName: p.lastName,
                    relationship: p.relationship ?? 'Parent',
                    phone: p.phone,
                    email: p.email ?? undefined,
                    addressLine1: p.addressLine1 ?? undefined,
                    addressLine2: p.addressLine2 ?? undefined,
                    city: p.city ?? undefined,
                    postcode: p.postcode ?? undefined,
                })),
                children: submittedChildren.map((c: any) => ({
                    firstName: c.firstName,
                    lastName: c.lastName,
                    dateOfBirth: c.dateOfBirth,
                    schoolYear: c.schoolYear,
                    sessions: c.sessions ?? [],
                })),
                emergencyContact: {
                    name: emergencyContact?.name ?? 'Not specified',
                    relationship: emergencyContact?.relationship ?? 'Not specified',
                    phone: emergencyContact?.phone ?? 'Not specified',
                },
                funding: {
                    type: funding?.types?.[0] ?? 'self_funded',
                    other: funding?.other ?? undefined,
                },
                specialNeeds: {
                    has: specialNeeds?.has ?? false,
                    details: specialNeeds?.details ?? undefined,
                },
                parentSignature: parentSignature ?? null,
            });
        }

        // In-app dashboard notification (fire-and-forget)
        notifyOwners({
            orgId: org.id,
            type: 'system',
            title: 'New Registration Submitted',
            message: `A registration form has been submitted and is awaiting your review.`,
        }).catch(() => {});

        return NextResponse.json({ success: true, registrationId: registration.id }, { status: 201 });
    } catch (err) {
        logger.error('[Registration] Error:', err);
        return NextResponse.json({ error: 'Failed to submit registration' }, { status: 500 });
    }
}

const REGISTER_READ_ROLES = ['ORG_OWNER', 'MANAGER', 'FRONT_DESK'] as const;
const VALID_REGISTRATION_STATUSES = ['awaiting_confirmation', 'signed_up', 'not_interested', 'pending'] as const;

export async function GET(req: NextRequest) {
    // ── 1. Authentication — derive org exclusively from session ────────────
    const session = await getApiSession();
    if (!session?.user?.organisationId) {
        return NextResponse.json(
            { error: 'Unauthorised' },
            { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
        );
    }

    const userRole = (session.user as any).role as string | undefined;
    if (!userRole || !REGISTER_READ_ROLES.includes(userRole as (typeof REGISTER_READ_ROLES)[number])) {
        return NextResponse.json(
            { error: 'Forbidden' },
            { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
        );
    }

    const orgId = session.user.organisationId;
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const centreId = searchParams.get('centreId');

    if (status && !VALID_REGISTRATION_STATUSES.includes(status as (typeof VALID_REGISTRATION_STATUSES)[number])) {
        return NextResponse.json(
            { error: 'Invalid status parameter' },
            { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
        );
    }

    if (centreId && !isValidUuid(centreId)) {
        return NextResponse.json(
            { error: 'Invalid centre ID' },
            { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
        );
    }

    // ── 2. Centre-level restriction for non-ORG_OWNER users ─────────────────
    let results;
    try {
        if (userRole === 'ORG_OWNER') {
            const conditions = [eq(registrations.organisationId, orgId)];
            if (centreId) {
                conditions.push(eq(registrations.centreId, centreId));
            }
            if (status) {
                conditions.push(eq(registrations.status, status as any));
            }
            results = await db.query.registrations.findMany({
                where: conditions.length === 1 ? conditions[0] : and(...conditions),
                with: {
                    registrationChildren: true,
                    registrationParents: true,
                },
                orderBy: (r, { desc }) => [desc(r.createdAt)],
                limit: 1000,
            });
        } else {
            const accessibleCentreIds = await getUserAccessibleCentreIds(session.user.id);
            if (accessibleCentreIds.length === 0) {
                return NextResponse.json([], {
                    headers: { 'Cache-Control': 'private, no-store' },
                });
            }
            if (centreId && !accessibleCentreIds.includes(centreId)) {
                return NextResponse.json(
                    { error: 'Forbidden' },
                    { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
                );
            }
            const centreCondition = centreId
                ? eq(registrations.centreId, centreId)
                : inArray(registrations.centreId, accessibleCentreIds);
            results = await db.query.registrations.findMany({
                where: status
                    ? and(
                        eq(registrations.organisationId, orgId),
                        centreCondition,
                        eq(registrations.status, status as any)
                      )
                    : and(
                        eq(registrations.organisationId, orgId),
                        centreCondition
                      ),
                with: {
                    registrationChildren: true,
                    registrationParents: true,
                },
                orderBy: (r, { desc }) => [desc(r.createdAt)],
                limit: 1000,
            });
        }
    } catch (error) {
        logger.error('[Registration API GET] Error:', error);
        return NextResponse.json(
            { error: 'Failed to load registrations', status: 500 },
            { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
        );
    }

    return NextResponse.json(results, {
        headers: { 'Cache-Control': 'private, no-store' },
    });
}
