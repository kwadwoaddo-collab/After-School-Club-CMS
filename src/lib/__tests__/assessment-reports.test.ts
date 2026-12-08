import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Hoisted Mocks ────────────────────────────────────────────────
const m = vi.hoisted(() => ({
  selectQueue: [] as any[][],
  inserts: [] as any[],
  updates: [] as any[],
  deletes: [] as any[],
  accessibleCentres: vi.fn(),
  sendEmail: vi.fn(),
  renderPdf: vi.fn(),
  currentParent: vi.fn(),
  assertCentreActive: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/permissions', () => ({
  getUserAccessibleCentreIds: m.accessibleCentres,
  getUserAccessibleCentres: vi.fn(),
  canUserAccessCentre: vi.fn(),
}));

vi.mock('@/lib/pdf/assessment-report-pdf', () => ({
  renderAssessmentReportPdfBuffer: m.renderPdf.mockResolvedValue(Buffer.from('%PDF-1.4 test pdf content')),
}));

vi.mock('@/lib/services/assessment-report-email', () => ({
  sendAssessmentReportEmail: m.sendEmail.mockResolvedValue({ success: true, messageId: 'msg-123' }),
}));

vi.mock('@/lib/parent-auth', () => ({
  getCurrentParent: m.currentParent,
}));

vi.mock('@/lib/centre-active', () => ({
  assertCentreActive: m.assertCentreActive,
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function makeSelectChain(rows: any[]) {
  const node: any = {
    from: () => node,
    innerJoin: () => node,
    leftJoin: () => node,
    where: () => node,
    orderBy: () => node,
    groupBy: () => Promise.resolve(rows),
    limit: () => Promise.resolve(rows),
    then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
  };
  return node;
}

vi.mock('@/db', () => ({
  db: {
    select: () => {
      const rows = m.selectQueue.shift() ?? [];
      return makeSelectChain(rows);
    },
    insert: (table: any) => ({
      values: (val: any) => {
        m.inserts.push({ table, val });
        const p: any = Promise.resolve([val]);
        p.returning = () => Promise.resolve([{ id: 'report-new-1', ...val }]);
        return p;
      },
    }),
    update: (table: any) => ({
      set: (val: any) => {
        m.updates.push({ table, val });
        return {
          where: () => ({
            returning: () => Promise.resolve([{ id: 'report-1', ...val }]),
            then: (res: any, rej: any) => Promise.resolve([{ id: 'report-1', ...val }]).then(res, rej),
          }),
        };
      },
    }),
    delete: (table: any) => ({
      where: (clause: any) => {
        m.deletes.push({ table, clause });
        return Promise.resolve({ count: 1 });
      },
    }),
  },
}));

import {
  getEnrolledStudentsForStaff,
  getAssessmentReports,
  getAssessmentReportById,
  createOrResumeAssessmentReport,
  updateAssessmentReport,
  submitAssessmentReport,
  withdrawAssessmentReport,
  approveAssessmentReport,
  rejectAssessmentReport,
  deleteAssessmentReport,
  sendAssessmentReportToParent,
  getParentVisibleAssessmentReports,
} from '../assessment-reports';

// ── Test Data Fixtures ──────────────────────────────────────────
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const CENTRE_A = '22222222-2222-4222-8222-222222222222';
const CENTRE_B = '33333333-3333-4333-8333-333333333333';
const TUTOR_ID = '44444444-4444-4444-8444-444444444444';
const MANAGER_ID = '55555555-5555-4555-8555-555555555555';
const CHILD_1 = '66666666-6666-4666-8666-666666666666';
const PARENT_1 = '77777777-7777-4777-8777-777777777777';

beforeEach(() => {
  vi.clearAllMocks();
  m.selectQueue.length = 0;
  m.inserts.length = 0;
  m.updates.length = 0;
  m.deletes.length = 0;
  m.accessibleCentres.mockResolvedValue([CENTRE_A]);
});

describe('Assessment Reports — RBAC, UK GDPR & State Machine', () => {
  // ── 1. UK GDPR & Enrolled Student Selector ────────────────────
  describe('getEnrolledStudentsForStaff (UK GDPR Minimisation)', () => {
    it('strictly strips all parent PII for TUTOR role', async () => {
      // 1st select: enrolled children with parent join
      m.selectQueue.push([
        {
          id: CHILD_1,
          firstName: 'Alice',
          lastName: 'Smith',
          schoolYear: 'Year 4',
          centreId: CENTRE_A,
          centreName: 'Sydenham Centre',
          parentId: PARENT_1,
          parentFirstName: 'Bob',
          parentLastName: 'Smith',
          parentEmail: 'bob.smith@example.test',
        },
      ]);
      // 2nd select: child subjects
      m.selectQueue.push([
        { childId: CHILD_1, subject: 'Maths', customSubject: null },
        { childId: CHILD_1, subject: 'English', customSubject: null },
      ]);

      const students = await getEnrolledStudentsForStaff(TUTOR_ID, 'TUTOR', ORG_ID);

      expect(students).toHaveLength(1);
      const student = students[0];
      expect(student).toEqual({
        id: CHILD_1,
        firstName: 'Alice',
        lastName: 'Smith',
        schoolYear: 'Year 4',
        centreId: CENTRE_A,
        centreName: 'Sydenham Centre',
        subjects: ['Maths', 'English'],
      });

      // UK GDPR / PII Minimisation Assertion:
      expect((student as any).parentEmail).toBeUndefined();
      expect((student as any).parentName).toBeUndefined();
      expect((student as any).parentId).toBeUndefined();
      expect((student as any).parentFirstName).toBeUndefined();
      expect((student as any).parentPhone).toBeUndefined();
      expect((student as any).billing).toBeUndefined();
    });

    it('returns parent contact details for MANAGER role', async () => {
      m.selectQueue.push([
        {
          id: CHILD_1,
          firstName: 'Alice',
          lastName: 'Smith',
          schoolYear: 'Year 4',
          centreId: CENTRE_A,
          centreName: 'Sydenham Centre',
          parentId: PARENT_1,
          parentFirstName: 'Bob',
          parentLastName: 'Smith',
          parentEmail: 'bob.smith@example.test',
        },
      ]);
      m.selectQueue.push([]);

      const students = await getEnrolledStudentsForStaff(MANAGER_ID, 'MANAGER', ORG_ID);
      expect(students[0]).toMatchObject({
        id: CHILD_1,
        parentName: 'Bob Smith',
        parentEmail: 'bob.smith@example.test',
      });
    });

    it('prevents querying an unassigned centre for non-owner staff', async () => {
      m.accessibleCentres.mockResolvedValue([CENTRE_A]);
      const students = await getEnrolledStudentsForStaff(TUTOR_ID, 'TUTOR', ORG_ID, CENTRE_B);
      expect(students).toEqual([]);
    });
  });

  // ── 2. Create and Draft Deduplication ─────────────────────────
  describe('createOrResumeAssessmentReport', () => {
    it('blocks FRONT_DESK from creating reports', async () => {
      await expect(
        createOrResumeAssessmentReport('fd-1', 'FRONT_DESK', 'Front Desk Staff', ORG_ID, {
          childId: CHILD_1,
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
        })
      ).rejects.toThrow('Front desk staff cannot create assessment reports.');
    });

    it('rejects un-enrolled lead children (isRegistered = false)', async () => {
      m.selectQueue.push([
        {
          id: CHILD_1,
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          isRegistered: false, // lead
          lifecycleStatus: 'active',
        },
      ]);

      await expect(
        createOrResumeAssessmentReport(TUTOR_ID, 'TUTOR', 'Jane Tutor', ORG_ID, {
          childId: CHILD_1,
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
        })
      ).rejects.toThrow('Cannot create assessment report for un-enrolled or stopped students.');
    });

    it('rejects stopped children', async () => {
      m.selectQueue.push([
        {
          id: CHILD_1,
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          isRegistered: true,
          lifecycleStatus: 'stopped', // stopped
        },
      ]);

      await expect(
        createOrResumeAssessmentReport(TUTOR_ID, 'TUTOR', 'Jane Tutor', ORG_ID, {
          childId: CHILD_1,
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
        })
      ).rejects.toThrow('Cannot create assessment report for un-enrolled or stopped students.');
    });

    it('enforces cross-centre isolation: tutor cannot create report for child at unassigned centre', async () => {
      m.accessibleCentres.mockResolvedValue([CENTRE_A]); // Tutor only has CENTRE_A
      m.selectQueue.push([
        {
          id: CHILD_1,
          organisationId: ORG_ID,
          centreId: CENTRE_B, // Child is at CENTRE_B
          isRegistered: true,
          lifecycleStatus: 'active',
        },
      ]);

      await expect(
        createOrResumeAssessmentReport(TUTOR_ID, 'TUTOR', 'Jane Tutor', ORG_ID, {
          childId: CHILD_1,
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
        })
      ).rejects.toThrow('You do not have access to this student’s centre.');
    });

    it('prevents duplicate open drafts for (childId, subject, reportType) by returning existing draft', async () => {
      const existingDraft = {
        id: 'draft-99',
        childId: CHILD_1,
        subject: 'Maths',
        reportType: 'Initial Assessment',
        status: 'draft',
        organisationId: ORG_ID,
        centreId: CENTRE_A,
      };

      // 1. Child lookup
      m.selectQueue.push([
        {
          id: CHILD_1,
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          isRegistered: true,
          lifecycleStatus: 'active',
        },
      ]);
      // 2. Existing draft lookup
      m.selectQueue.push([existingDraft]);

      const res = await createOrResumeAssessmentReport(TUTOR_ID, 'TUTOR', 'Jane Tutor', ORG_ID, {
        childId: CHILD_1,
        subject: 'Maths',
        reportType: 'Initial Assessment',
        assessmentDate: '2026-11-29',
        workingLevel: 'At Expected Standard',
      });

      expect(res.resumed).toBe(true);
      expect(res.report.id).toBe('draft-99');
      expect(m.inserts).toHaveLength(0); // No new insert!
    });

    it('blocks tutor from injecting managerComments on creation', async () => {
      // 1. Child lookup
      m.selectQueue.push([
        {
          id: CHILD_1,
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          isRegistered: true,
          lifecycleStatus: 'active',
        },
      ]);
      // 2. Existing draft lookup (none)
      m.selectQueue.push([]);

      const res = await createOrResumeAssessmentReport(TUTOR_ID, 'TUTOR', 'Jane Tutor', ORG_ID, {
        childId: CHILD_1,
        subject: 'Maths',
        reportType: 'Initial Assessment',
        assessmentDate: '2026-11-29',
        workingLevel: 'At Expected Standard',
        managerComments: 'Attempted injected comment',
      });

      expect(res.resumed).toBe(false);
      expect(m.inserts).toHaveLength(1);
      expect(m.inserts[0].val.managerComments).toBeNull(); // Cleaned!
    });
  });

  // ── 3. Update & Immutability Locks ────────────────────────────
  describe('updateAssessmentReport', () => {
    it('blocks FRONT_DESK from modifying reports', async () => {
      await expect(
        updateAssessmentReport('report-1', 'fd-1', 'FRONT_DESK', ORG_ID, { subject: 'English' })
      ).rejects.toThrow('Front desk staff cannot modify assessment reports.');
    });

    it('blocks tutor from updating another tutor’s report', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: 'other-tutor',
          status: 'draft',
        },
      ]);

      await expect(
        updateAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID, { subject: 'English' })
      ).rejects.toThrow('Tutors can only edit their own reports.');
    });

    it('locks approved and sent reports from tutor modification (immutability)', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'approved', // already approved
        },
      ]);

      await expect(
        updateAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID, { subject: 'English' })
      ).rejects.toThrow('Approved and sent reports are locked and cannot be modified.');
    });

    it('blocks tutor from updating managerComments', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'draft',
        },
      ]);

      await expect(
        updateAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID, { managerComments: 'Fake manager' })
      ).rejects.toThrow('Tutors cannot set or modify manager comments.');
    });
  });

  // ── 4. State Transitions (Submit, Withdraw, Approve, Reject) ──
  describe('State Transitions & Rejection Guard', () => {
    it('tutor can withdraw own submitted report back to draft prior to review', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'submitted',
        },
      ]);

      await withdrawAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID);
      expect(m.updates).toHaveLength(1);
      expect(m.updates[0].val).toMatchObject({
        status: 'draft',
        submittedAt: null,
        submittedBy: null,
      });
    });

    it('blocks approving a draft report (must be submitted)', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          status: 'draft', // not submitted
        },
      ]);

      await expect(
        approveAssessmentReport('report-1', MANAGER_ID, 'MANAGER', ORG_ID)
      ).rejects.toThrow('Cannot approve a report with status "draft". Must be in "submitted" status.');
    });

    it('rejects approval attempt from a TUTOR', async () => {
      await expect(
        approveAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID)
      ).rejects.toThrow('Only managers and organisation owners can approve assessment reports.');
    });

    it('enforces mandatory non-empty rejectionReason when rejecting report', async () => {
      await expect(
        rejectAssessmentReport('report-1', MANAGER_ID, 'MANAGER', ORG_ID, '   ')
      ).rejects.toThrow('A non-empty rejection reason is required when rejecting a report.');
    });

    it('manager can reject submitted report with valid reason', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          status: 'submitted',
        },
      ]);

      await rejectAssessmentReport(
        'report-1',
        MANAGER_ID,
        'MANAGER',
        ORG_ID,
        'Please expand on the areas for improvement.'
      );

      expect(m.updates).toHaveLength(1);
      expect(m.updates[0].val).toMatchObject({
        status: 'rejected',
        rejectionReason: 'Please expand on the areas for improvement.',
        rejectedBy: MANAGER_ID,
      });
    });
  });

  // ── 5. Delete Guard ───────────────────────────────────────────
  describe('deleteAssessmentReport', () => {
    it('blocks tutor from deleting submitted or approved reports', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          createdBy: TUTOR_ID,
          status: 'submitted',
        },
      ]);

      await expect(
        deleteAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID)
      ).rejects.toThrow('Only draft reports can be deleted.');
    });

    it('allows tutor to delete own draft report', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'draft',
        },
      ]);

      const res = await deleteAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID);
      expect(res.success).toBe(true);
      expect(m.deletes).toHaveLength(1);
    });
  });

  // ── 6. Send to Parent (Email + PDF Buffer Dispatch) ───────────
  describe('sendAssessmentReportToParent', () => {
    it('blocks sending a draft report (must be approved first)', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          status: 'draft',
          parentEmail: 'parent@example.test',
        },
      ]);

      await expect(
        sendAssessmentReportToParent('report-1', MANAGER_ID, 'MANAGER', ORG_ID)
      ).rejects.toThrow('Cannot send report in status "draft". Report must be approved first.');
    });

    it('generates PDF, sends email, transitions to sent, and writes audit event', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          centreName: 'Sydenham Centre',
          centreEmail: 'sydenham@example.test',
          childId: CHILD_1,
          childFirstName: 'Alice',
          childLastName: 'Smith',
          childSchoolYear: 'Year 4',
          authorName: 'Jane Tutor',
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
          status: 'approved',
          approvedAt: new Date(),
          parentFirstName: 'Bob',
          parentLastName: 'Smith',
          parentEmail: 'bob.smith@example.test',
        },
      ]);
      // Approver lookup
      m.selectQueue.push([{ name: 'Manager Mary', email: 'mary@example.test' }]);

      const res = await sendAssessmentReportToParent('report-1', MANAGER_ID, 'MANAGER', ORG_ID);
      expect(res.success).toBe(true);

      expect(m.renderPdf).toHaveBeenCalledOnce();
      expect(m.sendEmail).toHaveBeenCalledOnce();
      expect(m.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          parentEmail: 'bob.smith@example.test',
          studentName: 'Alice Smith',
          subject: 'Maths',
        })
      );

      // Status update to 'sent'
      expect(m.updates.some((u) => u.val.status === 'sent')).toBe(true);
      // Audit event
      expect(m.inserts.some((i) => i.val.eventType === 'assessment_report_sent')).toBe(true);
    });
  });

  // ── 7. Parent Portal Read Helper ──────────────────────────────
  describe('getParentVisibleAssessmentReports (Parent Portal)', () => {
    it('returns only approved and sent reports for the parent’s child and strips internal fields', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          childId: CHILD_1,
          childFirstName: 'Alice',
          childLastName: 'Smith',
          childSchoolYear: 'Year 4',
          centreName: 'Sydenham Centre',
          authorName: 'Jane Tutor',
          subject: 'Maths',
          reportType: 'Termly',
          assessmentDate: '2026-11-20',
          workingLevel: 'Above Expected Standard',
          status: 'approved',
        },
      ]);

      const reports = await getParentVisibleAssessmentReports(PARENT_1, ORG_ID);
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        id: 'report-1',
        childFirstName: 'Alice',
        status: 'approved',
      });
      // rejectionReason is stripped from query projection
      expect((reports[0] as any).rejectionReason).toBeUndefined();
    });
  });

    it('blocks FRONT_DESK from withdrawing assessment reports', async () => {
      await expect(
        withdrawAssessmentReport('report-1', 'front-desk-1', 'FRONT_DESK', ORG_ID)
      ).rejects.toThrow('Front desk staff cannot withdraw assessment reports.');
    });

    it('rejects cross-centre withdraw attempt by non-owner staff', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: 'other-centre',
          createdBy: TUTOR_ID,
          status: 'submitted',
        },
      ]);

      await expect(
        withdrawAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID)
      ).rejects.toThrow('You do not have access to this report’s centre.');
    });

    it('rejects cross-centre submit attempt by non-owner staff', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: 'other-centre',
          createdBy: TUTOR_ID,
          status: 'draft',
        },
      ]);

      await expect(
        submitAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID)
      ).rejects.toThrow('You do not have access to this report’s centre.');
    });

    it('rejects cross-centre delete attempt by tutor with revoked centre access', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: 'other-centre',
          createdBy: TUTOR_ID,
          status: 'draft',
        },
      ]);

      await expect(
        deleteAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID)
      ).rejects.toThrow('You do not have access to this report’s centre.');
    });

    it('prevents tutor from updating report in submitted status', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'submitted',
        },
      ]);

      await expect(
        updateAssessmentReport('report-1', TUTOR_ID, 'TUTOR', ORG_ID, { workingLevel: 'Exceeding' })
      ).rejects.toThrow('Cannot update report in status "submitted".');
    });

    it('prevents MANAGER and ORG_OWNER from updating approved or sent reports (immutability)', async () => {
      m.selectQueue.push([
        {
          id: 'report-1',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'approved',
        },
      ]);

      await expect(
        updateAssessmentReport('report-1', MANAGER_ID, 'MANAGER', ORG_ID, { workingLevel: 'Exceeding' })
      ).rejects.toThrow('Approved and sent reports are locked and cannot be modified.');

      m.selectQueue.push([
        {
          id: 'report-2',
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: TUTOR_ID,
          status: 'sent',
        },
      ]);

      await expect(
        updateAssessmentReport('report-2', 'owner-1', 'ORG_OWNER', ORG_ID, { workingLevel: 'Exceeding' })
      ).rejects.toThrow('Approved and sent reports are locked and cannot be modified.');
    });

    it('scopes draft lookup to tutor userId so two tutors do not collide on open drafts', async () => {
      // Child at Centre A
      m.selectQueue.push([
        {
          id: CHILD_1,
          centreId: CENTRE_A,
          isRegistered: true,
          status: 'active',
        },
      ]);
      // Draft query returns empty for Tutor B
      m.selectQueue.push([]);

      const res = await createOrResumeAssessmentReport(
        'tutor-b-id',
        'TUTOR',
        'Tutor Bob',
        ORG_ID,
        {
          childId: CHILD_1,
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
        }
      );

      expect(res.resumed).toBe(false);
      expect(m.inserts).toHaveLength(1);
      expect(m.inserts[0].val.createdBy).toBe('tutor-b-id');
    });

  describe("REG-03: Cross-Tutor Privacy and Access Control", () => {
    it("denies Tutor B from accessing Tutor A unapproved draft/submitted/rejected report via getAssessmentReportById", async () => {
      m.accessibleCentres.mockResolvedValue([CENTRE_A]);

      m.selectQueue.push([
        {
          id: "report-a-draft",
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: "user-tutor-a",
          status: "draft",
          subject: "Maths",
          reportType: "Initial Assessment",
          childFirstName: "Alice",
          childLastName: "Smith",
        },
      ]);

      const result = await getAssessmentReportById("report-a-draft", "user-tutor-b", "TUTOR", ORG_ID);
      expect(result).toBeNull();
    });

    it("denies Tutor B from accessing Tutor A rejected report via getAssessmentReportById (preventing manager comments leak)", async () => {
      m.accessibleCentres.mockResolvedValue([CENTRE_A]);

      m.selectQueue.push([
        {
          id: "report-a-rejected",
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: "user-tutor-a",
          status: "rejected",
          rejectionReason: "Needs more detailed working level evidence",
          subject: "English",
          reportType: "Half-Termly",
          childFirstName: "Bob",
          childLastName: "Jones",
        },
      ]);

      const result = await getAssessmentReportById("report-a-rejected", "user-tutor-b", "TUTOR", ORG_ID);
      expect(result).toBeNull();
    });

    it("allows Tutor B to view Tutor A approved report via getAssessmentReportById with parent PII redacted", async () => {
      m.accessibleCentres.mockResolvedValue([CENTRE_A]);

      m.selectQueue.push([
        {
          id: "report-a-approved",
          organisationId: ORG_ID,
          centreId: CENTRE_A,
          createdBy: "user-tutor-a",
          status: "approved",
          subject: "Maths",
          reportType: "Initial Assessment",
          childFirstName: "Alice",
          childLastName: "Smith",
          parentFirstName: "Secret",
          parentLastName: "Parent",
          parentEmail: "secret@parent.test",
        },
      ]);

      const result = await getAssessmentReportById("report-a-approved", "user-tutor-b", "TUTOR", ORG_ID);
      expect(result).not.toBeNull();
      expect(result?.id).toBe("report-a-approved");
      expect((result as any).parentFirstName).toBeUndefined();
      expect((result as any).parentLastName).toBeUndefined();
      expect((result as any).parentEmail).toBeUndefined();
    });

    it("scopes draft deduplication in createOrResumeAssessmentReport to author userId across all roles (including MANAGER)", async () => {
      m.selectQueue.push([
        {
          id: CHILD_1,
          centreId: CENTRE_A,
          isRegistered: true,
          status: "active",
        },
      ]);
      m.selectQueue.push([]);

      const res = await createOrResumeAssessmentReport(
        "manager-m-id",
        "MANAGER",
        "Manager Mary",
        ORG_ID,
        {
          childId: CHILD_1,
          subject: "Maths",
          reportType: "Initial Assessment",
          assessmentDate: "2026-11-29",
          workingLevel: "At Expected Standard",
        }
      );

      expect(res.resumed).toBe(false);
      expect(m.inserts).toHaveLength(1);
      expect(m.inserts[0].val.createdBy).toBe("manager-m-id");
    });
  });

  describe('PR #94 Archived-Centre Guard', () => {
    it('blocks createOrResumeAssessmentReport when centre is archived', async () => {
      m.selectQueue.push([
        {
          id: CHILD_1,
          centreId: CENTRE_A,
          isRegistered: true,
          lifecycleStatus: 'active',
        },
      ]);
      m.assertCentreActive.mockRejectedValueOnce(new Error('Centre not found or archived'));

      await expect(
        createOrResumeAssessmentReport(TUTOR_ID, 'Tutor Name', 'ORG_OWNER', ORG_ID, {
          childId: CHILD_1,
          subject: 'Maths',
          reportType: 'Initial Assessment',
          assessmentDate: '2026-11-29',
          workingLevel: 'At Expected Standard',
        })
      ).rejects.toThrow('Centre not found or archived');
    });
  });
});
