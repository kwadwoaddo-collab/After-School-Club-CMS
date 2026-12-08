import { db } from '@/db';
import {
  assessmentReports,
  children,
  centres,
  childSubjects,
  parents,
  users,
  auditEvents,
  type AssessmentReportStatus,
} from '@/db/schema';
import { and, eq, inArray, isNull, sql, desc, or, ilike } from 'drizzle-orm';
import { studentLifecycleStatusSql } from '@/features/students/lifecycle-queries';
import { getUserAccessibleCentreIds } from '@/lib/permissions';
import { assertCentreActive } from '@/lib/centre-active';
import { renderAssessmentReportPdfBuffer, type AssessmentReportPdfData } from '@/lib/pdf/assessment-report-pdf';
import { sendAssessmentReportEmail } from '@/lib/services/assessment-report-email';
import { getCurrentParent } from '@/lib/parent-auth';
import { logger } from '@/lib/logger';

// ── Types ────────────────────────────────────────────────────────
export type WorkingLevel =
  | 'Below Expected'
  | 'Working Towards Expected'
  | 'At Expected Standard'
  | 'Above Expected Standard'
  | 'Excellent';

export type ReportType =
  | 'Initial Assessment'
  | 'Half-Termly'
  | 'Termly'
  | 'Mock Exam'
  | 'End of Year'
  | string;

export interface TutorChildDTO {
  id: string;
  firstName: string;
  lastName: string;
  schoolYear: string;
  centreId: string;
  centreName: string;
  subjects: string[];
}

export interface StaffChildDTO extends TutorChildDTO {
  parentName?: string | null;
  parentEmail?: string | null;
}

export interface CreateAssessmentReportInput {
  childId: string;
  subject: string;
  reportType: ReportType;
  assessmentDate: string; // YYYY-MM-DD
  workingLevel: WorkingLevel | string;
  assessmentScore?: number | null;
  homeworkCompletion?: string | null;
  attendanceRating?: string | null;
  behaviourEngagement?: string | null;
  topicsCovered?: string | null;
  strengths?: string | null;
  areasForImprovement?: string | null;
  recommendations?: string | null;
  tutorFeedback?: string | null;
  additionalComments?: string | null;
  managerComments?: string | null;
  attachments?: Array<{ name: string; url: string; size?: number; type?: string }>;
  submitImmediately?: boolean;
}

export type UpdateAssessmentReportInput = Partial<CreateAssessmentReportInput>;

export interface AssessmentReportFilter {
  centreId?: string;
  childId?: string;
  status?: AssessmentReportStatus | 'all';
  subject?: string;
  reportType?: string;
  tutorId?: string;
  search?: string;
}

// ── Parent Auth Session Helper Export ────────────────────────────
export async function getParentSession() {
  return await getCurrentParent();
}

// ── 1. Enrolled Student Selector (Strict UK GDPR / PII Minimisation) ─
export async function getEnrolledStudentsForStaff(
  userId: string,
  role: string,
  orgId: string,
  filterCentreId?: string
): Promise<TutorChildDTO[] | StaffChildDTO[]> {
  let accessibleCentreIds: string[] = [];

  if (role === 'ORG_OWNER') {
    const orgCentres = await db
      .select({ id: centres.id })
      .from(centres)
      .where(and(eq(centres.organisationId, orgId), isNull(centres.archivedAt)));
    accessibleCentreIds = orgCentres.map((c) => c.id);
  } else {
    accessibleCentreIds = await getUserAccessibleCentreIds(userId);
  }

  if (accessibleCentreIds.length === 0) {
    return [];
  }

  if (filterCentreId) {
    if (!accessibleCentreIds.includes(filterCentreId)) {
      return [];
    }
    accessibleCentreIds = [filterCentreId];
  }

  // Query enrolled students (lifecycle status <> 'stopped', isRegistered = true, deletedAt IS NULL)
  const rows = await db
    .select({
      id: children.id,
      firstName: children.firstName,
      lastName: children.lastName,
      schoolYear: children.schoolYear,
      centreId: children.centreId,
      centreName: centres.name,
      parentId: children.parentId,
      parentFirstName: parents.firstName,
      parentLastName: parents.lastName,
      parentEmail: parents.email,
    })
    .from(children)
    .innerJoin(centres, eq(children.centreId, centres.id))
    .leftJoin(parents, eq(children.parentId, parents.id))
    .where(
      and(
        eq(children.organisationId, orgId),
        inArray(children.centreId, accessibleCentreIds),
        isNull(centres.archivedAt),
        eq(children.isRegistered, true),
        isNull(children.deletedAt),
        sql`${studentLifecycleStatusSql()} <> 'stopped'`
      )
    )
    .orderBy(children.lastName, children.firstName);

  if (rows.length === 0) return [];

  // Fetch subjects for these children
  const childIds = rows.map((r) => r.id);
  const subjectsRows = await db
    .select({
      childId: childSubjects.childId,
      subject: childSubjects.subject,
      customSubject: childSubjects.customSubject,
    })
    .from(childSubjects)
    .where(inArray(childSubjects.childId, childIds));

  const subjectsByChildId: Record<string, string[]> = {};
  for (const s of subjectsRows) {
    if (!subjectsByChildId[s.childId]) subjectsByChildId[s.childId] = [];
    const name = s.subject === 'Other' && s.customSubject ? s.customSubject : s.subject;
    subjectsByChildId[s.childId].push(name);
  }

  // Strict UK GDPR minimization for TUTOR role:
  // MUST NOT include parent email, phone, address, billing, invoices, collection passwords, or TFC refs.
  if (role === 'TUTOR') {
    return rows.map((r) => ({
      id: r.id,
      firstName: r.firstName,
      lastName: r.lastName,
      schoolYear: r.schoolYear,
      centreId: r.centreId!,
      centreName: r.centreName,
      subjects: subjectsByChildId[r.id] || [],
    }));
  }

  // For MANAGER / ORG_OWNER / FRONT_DESK
  return rows.map((r) => ({
    id: r.id,
    firstName: r.firstName,
    lastName: r.lastName,
    schoolYear: r.schoolYear,
    centreId: r.centreId!,
    centreName: r.centreName,
    subjects: subjectsByChildId[r.id] || [],
    parentName: [r.parentFirstName, r.parentLastName].filter(Boolean).join(' ') || null,
    parentEmail: r.parentEmail || null,
  }));
}

// ── 2. Query Assessment Reports (Scoped & Filtered) ──────────────
export async function getAssessmentReports(
  userId: string,
  role: string,
  orgId: string,
  filters: AssessmentReportFilter = {}
) {
  let accessibleCentres: string[] = [];
  if (role === 'ORG_OWNER') {
    const orgCentres = await db
      .select({ id: centres.id })
      .from(centres)
      .where(and(eq(centres.organisationId, orgId), isNull(centres.archivedAt)));
    accessibleCentres = orgCentres.map((c) => c.id);
  } else {
    accessibleCentres = await getUserAccessibleCentreIds(userId);
  }

  if (accessibleCentres.length === 0) {
    return [];
  }

  const conditions = [
    eq(assessmentReports.organisationId, orgId),
    inArray(assessmentReports.centreId, accessibleCentres),
    isNull(centres.archivedAt),
  ];

  if (filters.centreId) {
    if (!accessibleCentres.includes(filters.centreId)) return [];
    conditions.push(eq(assessmentReports.centreId, filters.centreId));
  }

  if (filters.childId) {
    conditions.push(eq(assessmentReports.childId, filters.childId));
  }

  if (filters.status && filters.status !== 'all') {
    conditions.push(eq(assessmentReports.status, filters.status));
  }

  if (filters.subject) {
    conditions.push(eq(assessmentReports.subject, filters.subject));
  }

  if (filters.reportType) {
    conditions.push(eq(assessmentReports.reportType, filters.reportType));
  }

  if (filters.tutorId) {
    conditions.push(eq(assessmentReports.createdBy, filters.tutorId));
  }

  // FRONT_DESK is strictly read-only for approved and sent reports
  if (role === 'FRONT_DESK') {
    conditions.push(inArray(assessmentReports.status, ['approved', 'sent']));
  }

  // TUTOR can view centre-wide approved/sent reports, but unapproved drafts/submitted/rejected are private to their author
  if (role === 'TUTOR') {
    conditions.push(or(inArray(assessmentReports.status, ['approved', 'sent']), eq(assessmentReports.createdBy, userId))!);
  }

  const query = db
    .select({
      id: assessmentReports.id,
      organisationId: assessmentReports.organisationId,
      centreId: assessmentReports.centreId,
      centreName: centres.name,
      childId: assessmentReports.childId,
      childFirstName: children.firstName,
      childLastName: children.lastName,
      childSchoolYear: children.schoolYear,
      createdBy: assessmentReports.createdBy,
      authorName: assessmentReports.authorName,
      subject: assessmentReports.subject,
      reportType: assessmentReports.reportType,
      assessmentDate: assessmentReports.assessmentDate,
      assessmentScore: assessmentReports.assessmentScore,
      workingLevel: assessmentReports.workingLevel,
      homeworkCompletion: assessmentReports.homeworkCompletion,
      attendanceRating: assessmentReports.attendanceRating,
      behaviourEngagement: assessmentReports.behaviourEngagement,
      topicsCovered: assessmentReports.topicsCovered,
      strengths: assessmentReports.strengths,
      areasForImprovement: assessmentReports.areasForImprovement,
      recommendations: assessmentReports.recommendations,
      tutorFeedback: assessmentReports.tutorFeedback,
      additionalComments: assessmentReports.additionalComments,
      managerComments: assessmentReports.managerComments,
      rejectionReason: assessmentReports.rejectionReason,
      attachments: assessmentReports.attachments,
      status: assessmentReports.status,
      submittedAt: assessmentReports.submittedAt,
      submittedBy: assessmentReports.submittedBy,
      approvedAt: assessmentReports.approvedAt,
      approvedBy: assessmentReports.approvedBy,
      rejectedAt: assessmentReports.rejectedAt,
      rejectedBy: assessmentReports.rejectedBy,
      sentAt: assessmentReports.sentAt,
      sentBy: assessmentReports.sentBy,
      createdAt: assessmentReports.createdAt,
      updatedAt: assessmentReports.updatedAt,
      parentFirstName: parents.firstName,
      parentLastName: parents.lastName,
      parentEmail: parents.email,
    })
    .from(assessmentReports)
    .innerJoin(centres, eq(assessmentReports.centreId, centres.id))
    .innerJoin(children, eq(assessmentReports.childId, children.id))
    .leftJoin(parents, eq(children.parentId, parents.id))
    .where(and(...conditions))
    .orderBy(desc(assessmentReports.assessmentDate), desc(assessmentReports.createdAt));

  const rows = await query;

  if (filters.search && filters.search.trim()) {
    const term = filters.search.toLowerCase().trim();
    return rows.filter((r) =>
      r.childFirstName.toLowerCase().includes(term) ||
      r.childLastName.toLowerCase().includes(term) ||
      r.authorName.toLowerCase().includes(term) ||
      r.subject.toLowerCase().includes(term) ||
      r.reportType.toLowerCase().includes(term)
    ).map((r) => sanitizeReportRowForRole(r, role));
  }

  return rows.map((r) => sanitizeReportRowForRole(r, role));
}

function sanitizeReportRowForRole<T extends { parentFirstName?: string | null; parentLastName?: string | null; parentEmail?: string | null }>(row: T, role: string) {
  if (role === 'TUTOR') {
    // Zero parent PII to tutor
    const { parentFirstName, parentLastName, parentEmail, ...safe } = row;
    return safe;
  }
  return row;
}

// ── 3. Get Single Report by ID ──────────────────────────────────
export async function getAssessmentReportById(
  reportId: string,
  userId: string,
  role: string,
  orgId: string
) {
  const [report] = await db
    .select({
      id: assessmentReports.id,
      organisationId: assessmentReports.organisationId,
      centreId: assessmentReports.centreId,
      centreName: centres.name,
      centreEmail: centres.billingEmail,
      centrePhone: centres.billingPhone,
      childId: assessmentReports.childId,
      childFirstName: children.firstName,
      childLastName: children.lastName,
      childSchoolYear: children.schoolYear,
      createdBy: assessmentReports.createdBy,
      authorName: assessmentReports.authorName,
      subject: assessmentReports.subject,
      reportType: assessmentReports.reportType,
      assessmentDate: assessmentReports.assessmentDate,
      assessmentScore: assessmentReports.assessmentScore,
      workingLevel: assessmentReports.workingLevel,
      homeworkCompletion: assessmentReports.homeworkCompletion,
      attendanceRating: assessmentReports.attendanceRating,
      behaviourEngagement: assessmentReports.behaviourEngagement,
      topicsCovered: assessmentReports.topicsCovered,
      strengths: assessmentReports.strengths,
      areasForImprovement: assessmentReports.areasForImprovement,
      recommendations: assessmentReports.recommendations,
      tutorFeedback: assessmentReports.tutorFeedback,
      additionalComments: assessmentReports.additionalComments,
      managerComments: assessmentReports.managerComments,
      rejectionReason: assessmentReports.rejectionReason,
      attachments: assessmentReports.attachments,
      status: assessmentReports.status,
      submittedAt: assessmentReports.submittedAt,
      submittedBy: assessmentReports.submittedBy,
      approvedAt: assessmentReports.approvedAt,
      approvedBy: assessmentReports.approvedBy,
      rejectedAt: assessmentReports.rejectedAt,
      rejectedBy: assessmentReports.rejectedBy,
      sentAt: assessmentReports.sentAt,
      sentBy: assessmentReports.sentBy,
      createdAt: assessmentReports.createdAt,
      updatedAt: assessmentReports.updatedAt,
      parentFirstName: parents.firstName,
      parentLastName: parents.lastName,
      parentEmail: parents.email,
    })
    .from(assessmentReports)
    .innerJoin(centres, eq(assessmentReports.centreId, centres.id))
    .innerJoin(children, eq(assessmentReports.childId, children.id))
    .leftJoin(parents, eq(children.parentId, parents.id))
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!report) return null;

  // Verify centre access
  if (role !== 'ORG_OWNER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(report.centreId)) {
      return null;
    }
  }

  // FRONT_DESK check
  if (role === 'FRONT_DESK' && !['approved', 'sent'].includes(report.status)) {
    return null;
  }

  // TUTOR check: unapproved draft/submitted/rejected reports are private to their author
  if (role === 'TUTOR' && !['approved', 'sent'].includes(report.status) && report.createdBy !== userId) {
    return null;
  }

  return sanitizeReportRowForRole(report, role);
}

// ── 4. Create or Resume Assessment Report (Draft Deduplication) ───
export async function createOrResumeAssessmentReport(
  userId: string,
  userRole: string,
  userName: string,
  orgId: string,
  input: CreateAssessmentReportInput
): Promise<{ report: typeof assessmentReports.$inferSelect; resumed: boolean }> {
  if (userRole === 'FRONT_DESK') {
    throw new Error('Front desk staff cannot create assessment reports.');
  }

  // Validate Score Range
  if (input.assessmentScore != null && (input.assessmentScore < 0 || input.assessmentScore > 100)) {
    throw new Error('Assessment score must be between 0 and 100.');
  }

  // Check child enrolment and centre assignment
  const [child] = await db
    .select({
      id: children.id,
      organisationId: children.organisationId,
      centreId: children.centreId,
      isRegistered: children.isRegistered,
      deletedAt: children.deletedAt,
      lifecycleStatus: studentLifecycleStatusSql(),
    })
    .from(children)
    .where(
      and(
        eq(children.id, input.childId),
        eq(children.organisationId, orgId),
        isNull(children.deletedAt)
      )
    );

  if (!child) {
    throw new Error('Child not found or inaccessible in this organisation.');
  }

  if (!child.isRegistered || child.lifecycleStatus === 'stopped') {
    throw new Error('Cannot create assessment report for un-enrolled or stopped students.');
  }

  if (!child.centreId) {
    throw new Error('Child is not assigned to a centre.');
  }

  await assertCentreActive(child.centreId, orgId);

  // Check centre access for tutor/manager
  if (userRole !== 'ORG_OWNER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(child.centreId)) {
      throw new Error('You do not have access to this student’s centre.');
    }
  }

  // Check for existing open draft: (childId, subject, reportType, scoped to author across all roles)
  const draftConditions = [
    eq(assessmentReports.organisationId, orgId),
    eq(assessmentReports.childId, input.childId),
    eq(assessmentReports.subject, input.subject),
    eq(assessmentReports.reportType, input.reportType),
    eq(assessmentReports.status, 'draft'),
    eq(assessmentReports.createdBy, userId),
  ];

  const [existingDraft] = await db
    .select()
    .from(assessmentReports)
    .where(and(...draftConditions));

  if (existingDraft) {
    // Return / resume existing draft
    return { report: existingDraft, resumed: true };
  }

  // Create new report
  const initialStatus: AssessmentReportStatus = input.submitImmediately ? 'submitted' : 'draft';
  const now = new Date();

  // Tutor cannot set manager comments
  const safeManagerComments = userRole === 'TUTOR' ? null : (input.managerComments || null);

  const [created] = await db
    .insert(assessmentReports)
    .values({
      organisationId: orgId,
      centreId: child.centreId,
      childId: child.id,
      createdBy: userId,
      authorName: userName || 'Tutor',
      subject: input.subject,
      reportType: input.reportType,
      assessmentDate: input.assessmentDate,
      assessmentScore: input.assessmentScore ?? null,
      workingLevel: input.workingLevel,
      homeworkCompletion: input.homeworkCompletion || null,
      attendanceRating: input.attendanceRating || null,
      behaviourEngagement: input.behaviourEngagement || null,
      topicsCovered: input.topicsCovered || null,
      strengths: input.strengths || null,
      areasForImprovement: input.areasForImprovement || null,
      recommendations: input.recommendations || null,
      tutorFeedback: input.tutorFeedback || null,
      additionalComments: input.additionalComments || null,
      managerComments: safeManagerComments,
      rejectionReason: null,
      attachments: input.attachments || [],
      status: initialStatus,
      submittedAt: input.submitImmediately ? now : null,
      submittedBy: input.submitImmediately ? userId : null,
      approvedAt: null,
      approvedBy: null,
      rejectedAt: null,
      rejectedBy: null,
      sentAt: null,
      sentBy: null,
    })
    .returning();

  return { report: created, resumed: false };
}

// ── 5. Update Assessment Report (State & Field Guards) ─────────────
export async function updateAssessmentReport(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string,
  input: UpdateAssessmentReportInput
) {
  if (userRole === 'FRONT_DESK') {
    throw new Error('Front desk staff cannot modify assessment reports.');
  }

  const [existing] = await db
    .select()
    .from(assessmentReports)
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!existing) {
    throw new Error('Assessment report not found.');
  }

  await assertCentreActive(existing.centreId, orgId);

  // Centre access guard
  if (userRole !== 'ORG_OWNER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(existing.centreId)) {
      throw new Error('You do not have access to this report’s centre.');
    }
  }

  // Immutability: Approved and sent reports cannot be edited by ANY role
  if (existing.status === 'approved' || existing.status === 'sent') {
    throw new Error('Approved and sent reports are locked and cannot be modified.');
  }

  if (userRole === 'TUTOR') {
    if (existing.createdBy !== userId) {
      throw new Error('Tutors can only edit their own reports.');
    }

    // Tutor can only edit draft or rejected reports (never submitted)
    if (!['draft', 'rejected'].includes(existing.status)) {
      throw new Error(`Cannot update report in status "${existing.status}".`);
    }
  } else {
    // Managers/Owners can only edit draft, rejected, or submitted
    if (!['draft', 'rejected', 'submitted'].includes(existing.status)) {
      throw new Error(`Cannot update report in status "${existing.status}".`);
    }
  }

  if (input.assessmentScore != null && (input.assessmentScore < 0 || input.assessmentScore > 100)) {
    throw new Error('Assessment score must be between 0 and 100.');
  }

  const updates: Partial<typeof assessmentReports.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (input.subject !== undefined) updates.subject = input.subject;
  if (input.reportType !== undefined) updates.reportType = input.reportType;
  if (input.assessmentDate !== undefined) updates.assessmentDate = input.assessmentDate;
  if (input.assessmentScore !== undefined) updates.assessmentScore = input.assessmentScore;
  if (input.workingLevel !== undefined) updates.workingLevel = input.workingLevel;
  if (input.homeworkCompletion !== undefined) updates.homeworkCompletion = input.homeworkCompletion;
  if (input.attendanceRating !== undefined) updates.attendanceRating = input.attendanceRating;
  if (input.behaviourEngagement !== undefined) updates.behaviourEngagement = input.behaviourEngagement;
  if (input.topicsCovered !== undefined) updates.topicsCovered = input.topicsCovered;
  if (input.strengths !== undefined) updates.strengths = input.strengths;
  if (input.areasForImprovement !== undefined) updates.areasForImprovement = input.areasForImprovement;
  if (input.recommendations !== undefined) updates.recommendations = input.recommendations;
  if (input.tutorFeedback !== undefined) updates.tutorFeedback = input.tutorFeedback;
  if (input.additionalComments !== undefined) updates.additionalComments = input.additionalComments;
  if (input.attachments !== undefined) updates.attachments = input.attachments;

  // Manager comments: Only Manager or Owner can set
  if (input.managerComments !== undefined) {
    if (userRole === 'TUTOR') {
      throw new Error('Tutors cannot set or modify manager comments.');
    }
    updates.managerComments = input.managerComments;
  }

  if (input.submitImmediately) {
    updates.status = 'submitted';
    updates.submittedAt = new Date();
    updates.submittedBy = userId;
    updates.rejectionReason = null;
  }

  const [updated] = await db
    .update(assessmentReports)
    .set(updates)
    .where(and(eq(assessmentReports.id, reportId), eq(assessmentReports.organisationId, orgId)))
    .returning();

  return updated;
}

// ── 6. State Machine: Submit Report ───────────────────────────────
export async function submitAssessmentReport(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string
) {
  if (userRole === 'FRONT_DESK') {
    throw new Error('Front desk staff cannot submit assessment reports.');
  }

  const [existing] = await db
    .select()
    .from(assessmentReports)
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!existing) throw new Error('Assessment report not found.');

  await assertCentreActive(existing.centreId, orgId);

  if (userRole !== 'ORG_OWNER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(existing.centreId)) {
      throw new Error('You do not have access to this report’s centre.');
    }
  }

  if (userRole === 'TUTOR' && existing.createdBy !== userId) {
    throw new Error('Tutors can only submit their own reports.');
  }

  if (existing.status !== 'draft' && existing.status !== 'rejected') {
    throw new Error(`Cannot submit a report that is currently in status "${existing.status}".`);
  }

  const [updated] = await db
    .update(assessmentReports)
    .set({
      status: 'submitted',
      submittedAt: new Date(),
      submittedBy: userId,
      rejectionReason: null,
      updatedAt: new Date(),
    })
    .where(and(eq(assessmentReports.id, reportId), eq(assessmentReports.organisationId, orgId)))
    .returning();

  return updated;
}

// ── 7. State Machine: Withdraw Submitted Report Back to Draft ────
export async function withdrawAssessmentReport(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string
) {
  if (userRole === 'FRONT_DESK') {
    throw new Error('Front desk staff cannot withdraw assessment reports.');
  }

  const [existing] = await db
    .select()
    .from(assessmentReports)
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!existing) throw new Error('Assessment report not found.');

  await assertCentreActive(existing.centreId, orgId);

  if (userRole !== 'ORG_OWNER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(existing.centreId)) {
      throw new Error('You do not have access to this report’s centre.');
    }
  }

  if (userRole === 'TUTOR' && existing.createdBy !== userId) {
    throw new Error('Tutors can only withdraw their own reports.');
  }

  if (existing.status !== 'submitted') {
    throw new Error(`Cannot withdraw report with status "${existing.status}". Only submitted reports can be withdrawn.`);
  }

  const [updated] = await db
    .update(assessmentReports)
    .set({
      status: 'draft',
      submittedAt: null,
      submittedBy: null,
      updatedAt: new Date(),
    })
    .where(and(eq(assessmentReports.id, reportId), eq(assessmentReports.organisationId, orgId)))
    .returning();

  return updated;
}

// ── 8. State Machine: Approve Report ─────────────────────────────
export async function approveAssessmentReport(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string,
  managerComments?: string
) {
  if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
    throw new Error('Only managers and organisation owners can approve assessment reports.');
  }

  const [existing] = await db
    .select()
    .from(assessmentReports)
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!existing) throw new Error('Assessment report not found.');

  await assertCentreActive(existing.centreId, orgId);

  if (userRole === 'MANAGER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(existing.centreId)) {
      throw new Error('You do not have access to approve reports for this centre.');
    }
  }

  if (existing.status !== 'submitted') {
    throw new Error(`Cannot approve a report with status "${existing.status}". Must be in "submitted" status.`);
  }

  const [updated] = await db
    .update(assessmentReports)
    .set({
      status: 'approved',
      approvedAt: new Date(),
      approvedBy: userId,
      managerComments: managerComments !== undefined ? managerComments : existing.managerComments,
      rejectionReason: null,
      updatedAt: new Date(),
    })
    .where(eq(assessmentReports.id, reportId))
    .returning();

  return updated;
}

// ── 9. State Machine: Reject Report ──────────────────────────────
export async function rejectAssessmentReport(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string,
  rejectionReason: string
) {
  if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
    throw new Error('Only managers and organisation owners can reject assessment reports.');
  }

  if (!rejectionReason || !rejectionReason.trim()) {
    throw new Error('A non-empty rejection reason is required when rejecting a report.');
  }

  const [existing] = await db
    .select()
    .from(assessmentReports)
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!existing) throw new Error('Assessment report not found.');

  await assertCentreActive(existing.centreId, orgId);

  if (userRole === 'MANAGER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(existing.centreId)) {
      throw new Error('You do not have access to reject reports for this centre.');
    }
  }

  if (existing.status !== 'submitted') {
    throw new Error(`Cannot reject a report with status "${existing.status}". Must be in "submitted" status.`);
  }

  const [updated] = await db
    .update(assessmentReports)
    .set({
      status: 'rejected',
      rejectedAt: new Date(),
      rejectedBy: userId,
      rejectionReason: rejectionReason.trim(),
      updatedAt: new Date(),
    })
    .where(eq(assessmentReports.id, reportId))
    .returning();

  return updated;
}

// ── 10. Delete Report ─────────────────────────────────────────────
export async function deleteAssessmentReport(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string
) {
  if (userRole === 'FRONT_DESK') {
    throw new Error('Front desk staff cannot delete assessment reports.');
  }

  const [existing] = await db
    .select()
    .from(assessmentReports)
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!existing) throw new Error('Assessment report not found.');

  await assertCentreActive(existing.centreId, orgId);

  if (existing.status !== 'draft') {
    throw new Error('Only draft reports can be deleted.');
  }

  if (userRole === 'TUTOR' && existing.createdBy !== userId) {
    throw new Error('Tutors can only delete their own draft reports.');
  }

  if (userRole !== 'ORG_OWNER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(existing.centreId)) {
      throw new Error('You do not have access to this report’s centre.');
    }
  }

  await db
    .delete(assessmentReports)
    .where(and(eq(assessmentReports.id, reportId), eq(assessmentReports.organisationId, orgId)));

  return { success: true };
}

// ── 11. Send Report to Parent (Email + PDF + Portal link) ─────────
export async function sendAssessmentReportToParent(
  reportId: string,
  userId: string,
  userRole: string,
  orgId: string
): Promise<{ success: boolean; error?: string }> {
  if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
    throw new Error('Only managers and organisation owners can send reports to parents.');
  }

  const [report] = await db
    .select({
      id: assessmentReports.id,
      organisationId: assessmentReports.organisationId,
      centreId: assessmentReports.centreId,
      centreName: centres.name,
      centreEmail: centres.billingEmail,
      centrePhone: centres.billingPhone,
      childId: assessmentReports.childId,
      childFirstName: children.firstName,
      childLastName: children.lastName,
      childSchoolYear: children.schoolYear,
      createdBy: assessmentReports.createdBy,
      authorName: assessmentReports.authorName,
      subject: assessmentReports.subject,
      reportType: assessmentReports.reportType,
      assessmentDate: assessmentReports.assessmentDate,
      assessmentScore: assessmentReports.assessmentScore,
      workingLevel: assessmentReports.workingLevel,
      homeworkCompletion: assessmentReports.homeworkCompletion,
      attendanceRating: assessmentReports.attendanceRating,
      behaviourEngagement: assessmentReports.behaviourEngagement,
      topicsCovered: assessmentReports.topicsCovered,
      strengths: assessmentReports.strengths,
      areasForImprovement: assessmentReports.areasForImprovement,
      recommendations: assessmentReports.recommendations,
      tutorFeedback: assessmentReports.tutorFeedback,
      additionalComments: assessmentReports.additionalComments,
      managerComments: assessmentReports.managerComments,
      status: assessmentReports.status,
      approvedAt: assessmentReports.approvedAt,
      parentId: parents.id,
      parentFirstName: parents.firstName,
      parentLastName: parents.lastName,
      parentEmail: parents.email,
    })
    .from(assessmentReports)
    .innerJoin(centres, eq(assessmentReports.centreId, centres.id))
    .innerJoin(children, eq(assessmentReports.childId, children.id))
    .leftJoin(parents, eq(children.parentId, parents.id))
    .where(
      and(
        eq(assessmentReports.id, reportId),
        eq(assessmentReports.organisationId, orgId),
        isNull(centres.archivedAt)
      )
    );

  if (!report) throw new Error('Assessment report not found.');

  await assertCentreActive(report.centreId, orgId);

  if (userRole === 'MANAGER') {
    const accessibleCentreIds = await getUserAccessibleCentreIds(userId);
    if (!accessibleCentreIds.includes(report.centreId)) {
      throw new Error('You do not have access to send reports for this centre.');
    }
  }

  if (report.status !== 'approved' && report.status !== 'sent') {
    throw new Error(`Cannot send report in status "${report.status}". Report must be approved first.`);
  }

  if (!report.parentEmail) {
    throw new Error('Parent email is missing on this student profile.');
  }

  // Get approver user name if available
  const [approver] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId));

  // Build PDF Buffer
  const studentFullName = `${report.childFirstName} ${report.childLastName}`.trim();
  const parentFullName = [report.parentFirstName, report.parentLastName].filter(Boolean).join(' ') || 'Parent/Guardian';

  const pdfData: AssessmentReportPdfData = {
    report: {
      id: report.id,
      subject: report.subject,
      reportType: report.reportType,
      assessmentDate: report.assessmentDate,
      assessmentScore: report.assessmentScore,
      workingLevel: report.workingLevel,
      homeworkCompletion: report.homeworkCompletion,
      attendanceRating: report.attendanceRating,
      behaviourEngagement: report.behaviourEngagement,
      topicsCovered: report.topicsCovered,
      strengths: report.strengths,
      areasForImprovement: report.areasForImprovement,
      recommendations: report.recommendations,
      tutorFeedback: report.tutorFeedback,
      additionalComments: report.additionalComments,
      managerComments: report.managerComments,
      status: report.status,
      approvedAt: report.approvedAt,
    },
    student: {
      name: studentFullName,
      parentName: parentFullName,
      yearGroup: report.childSchoolYear,
    },
    centre: {
      name: report.centreName,
      email: report.centreEmail,
    },
    tutor: {
      name: report.authorName,
    },
    approver: {
      name: approver?.name || approver?.email || 'Centre Manager',
    },
  };

  const pdfBuffer = await renderAssessmentReportPdfBuffer(pdfData);

  const emailRes = await sendAssessmentReportEmail({
    parentEmail: report.parentEmail,
    parentName: parentFullName,
    studentName: studentFullName,
    subject: report.subject,
    reportType: report.reportType,
    reportDate: report.assessmentDate,
    workingLevel: report.workingLevel,
    centreName: report.centreName,
    centreEmail: report.centreEmail || undefined,
    centrePhone: report.centrePhone || undefined,
    pdfBuffer,
  });

  if (!emailRes.success) {
    return { success: false, error: emailRes.error || 'Failed to dispatch report email' };
  }

  // Update status to 'sent'
  await db
    .update(assessmentReports)
    .set({
      status: 'sent',
      sentAt: new Date(),
      sentBy: userId,
      updatedAt: new Date(),
    })
    .where(eq(assessmentReports.id, reportId));

  // Log audit event
  await db.insert(auditEvents).values({
    organisationId: orgId,
    userId,
    eventType: 'assessment_report_sent',
    eventData: JSON.stringify({
      reportId,
      childId: report.childId,
      parentEmail: report.parentEmail,
      status: 'sent',
    }),
  });

  return { success: true };
}

// ── 12. Bulk Operations (Manager / Org Owner) ────────────────────
export async function bulkApproveAssessmentReports(
  reportIds: string[],
  userId: string,
  userRole: string,
  orgId: string
) {
  if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
    throw new Error('Only managers and organisation owners can bulk approve reports.');
  }

  const results: Array<{ id: string; success: boolean; error?: string }> = [];
  for (const id of reportIds) {
    try {
      await approveAssessmentReport(id, userId, userRole, orgId);
      results.push({ id, success: true });
    } catch (err) {
      results.push({ id, success: false, error: err instanceof Error ? err.message : 'Unknown error' });
    }
  }
  return results;
}

export async function bulkSendAssessmentReports(
  reportIds: string[],
  userId: string,
  userRole: string,
  orgId: string
) {
  if (userRole !== 'ORG_OWNER' && userRole !== 'MANAGER') {
    throw new Error('Only managers and organisation owners can bulk send reports.');
  }

  const results: Array<{ id: string; success: boolean; error?: string }> = [];
  for (const id of reportIds) {
    try {
      const res = await sendAssessmentReportToParent(id, userId, userRole, orgId);
      results.push({ id, success: res.success, error: res.error });
    } catch (err) {
      results.push({ id, success: false, error: err instanceof Error ? err.message : 'Unknown error' });
    }
  }
  return results;
}

// ── 13. Parent Portal Read Helper ─────────────────────────────────
/**
 * For /portal: Returns ONLY approved and sent reports for non-deleted children belonging
 * to the authenticated parent.
 * Strictly strips internal fields (rejectionReason, audit user IDs).
 */
export async function getParentVisibleAssessmentReports(
  parentId: string,
  organisationId: string
) {
  const rows = await db
    .select({
      id: assessmentReports.id,
      childId: assessmentReports.childId,
      childFirstName: children.firstName,
      childLastName: children.lastName,
      childSchoolYear: children.schoolYear,
      centreName: centres.name,
      authorName: assessmentReports.authorName,
      subject: assessmentReports.subject,
      reportType: assessmentReports.reportType,
      assessmentDate: assessmentReports.assessmentDate,
      assessmentScore: assessmentReports.assessmentScore,
      workingLevel: assessmentReports.workingLevel,
      homeworkCompletion: assessmentReports.homeworkCompletion,
      attendanceRating: assessmentReports.attendanceRating,
      behaviourEngagement: assessmentReports.behaviourEngagement,
      topicsCovered: assessmentReports.topicsCovered,
      strengths: assessmentReports.strengths,
      areasForImprovement: assessmentReports.areasForImprovement,
      recommendations: assessmentReports.recommendations,
      tutorFeedback: assessmentReports.tutorFeedback,
      additionalComments: assessmentReports.additionalComments,
      managerComments: assessmentReports.managerComments,
      attachments: assessmentReports.attachments,
      status: assessmentReports.status,
      approvedAt: assessmentReports.approvedAt,
      sentAt: assessmentReports.sentAt,
      createdAt: assessmentReports.createdAt,
    })
    .from(assessmentReports)
    .innerJoin(children, eq(assessmentReports.childId, children.id))
    .innerJoin(centres, eq(assessmentReports.centreId, centres.id))
    .where(
      and(
        eq(children.parentId, parentId),
        isNull(children.deletedAt),
        isNull(centres.archivedAt),
        eq(assessmentReports.organisationId, organisationId),
        inArray(assessmentReports.status, ['approved', 'sent'])
      )
    )
    .orderBy(desc(assessmentReports.assessmentDate), desc(assessmentReports.createdAt));

  return rows;
}
