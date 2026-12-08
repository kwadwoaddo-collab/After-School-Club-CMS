'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requireTenantSession } from '@/lib/session';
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
  bulkApproveAssessmentReports,
  bulkSendAssessmentReports,
  type AssessmentReportFilter,
} from '@/lib/assessment-reports';

const reportInputSchema = z.object({
  childId: z.string().uuid('Invalid child ID'),
  subject: z.string().min(1, 'Subject is required').max(100),
  reportType: z.string().min(1, 'Report type is required').max(50),
  assessmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  workingLevel: z.string().min(1, 'Working level is required').max(50),
  assessmentScore: z.number().int().min(0).max(100).nullable().optional(),
  homeworkCompletion: z.string().max(50).nullable().optional(),
  attendanceRating: z.string().max(50).nullable().optional(),
  behaviourEngagement: z.string().max(50).nullable().optional(),
  topicsCovered: z.string().nullable().optional(),
  strengths: z.string().nullable().optional(),
  areasForImprovement: z.string().nullable().optional(),
  recommendations: z.string().nullable().optional(),
  tutorFeedback: z.string().nullable().optional(),
  additionalComments: z.string().nullable().optional(),
  managerComments: z.string().nullable().optional(),
  attachments: z
    .array(
      z.object({
        name: z.string(),
        url: z.string(),
        size: z.number().optional(),
        type: z.string().optional(),
      })
    )
    .optional(),
  submitImmediately: z.boolean().optional(),
});

const reportUpdateSchema = reportInputSchema.partial();

export async function fetchEnrolledStudentsAction(centreId?: string) {
  try {
    const session = await requireTenantSession();
    const students = await getEnrolledStudentsForStaff(
      session.user.id,
      session.user.role,
      session.user.organisationId!,
      centreId
    );
    return { success: true as const, data: students };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to fetch enrolled students' };
  }
}

export async function fetchAssessmentReportsAction(filters: AssessmentReportFilter = {}) {
  try {
    const session = await requireTenantSession();
    const reports = await getAssessmentReports(
      session.user.id,
      session.user.role,
      session.user.organisationId!,
      filters
    );
    return { success: true as const, data: reports };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to fetch assessment reports' };
  }
}

export async function fetchAssessmentReportByIdAction(reportId: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const session = await requireTenantSession();
    const report = await getAssessmentReportById(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    if (!report) {
      return { success: false as const, error: 'Report not found or inaccessible.' };
    }
    return { success: true as const, data: report };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to fetch report' };
  }
}

export async function createOrResumeReportAction(rawInput: unknown) {
  try {
    const input = reportInputSchema.parse(rawInput);
    const session = await requireTenantSession();
    const userName = session.user.name || session.user.email || 'Tutor';
    const result = await createOrResumeAssessmentReport(
      session.user.id,
      session.user.role,
      userName,
      session.user.organisationId!,
      input
    );
    revalidatePath('/dashboard/assessments');
    return { success: true as const, data: result.report, resumed: result.resumed };
  } catch (err) {
    if (err instanceof z.ZodError) {
      return { success: false as const, error: err.issues[0]?.message || 'Invalid input data' };
    }
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to save report' };
  }
}

export async function updateReportAction(reportId: string, rawInput: unknown) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const input = reportUpdateSchema.parse(rawInput);
    const session = await requireTenantSession();
    const updated = await updateAssessmentReport(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!,
      input
    );
    revalidatePath('/dashboard/assessments');
    revalidatePath(`/dashboard/assessments/${reportId}`);
    return { success: true as const, data: updated };
  } catch (err) {
    if (err instanceof z.ZodError) {
      return { success: false as const, error: err.issues[0]?.message || 'Invalid input data' };
    }
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to update report' };
  }
}

export async function submitReportAction(reportId: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const session = await requireTenantSession();
    const updated = await submitAssessmentReport(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    revalidatePath('/dashboard/assessments');
    revalidatePath(`/dashboard/assessments/${reportId}`);
    return { success: true as const, data: updated };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to submit report' };
  }
}

export async function withdrawReportAction(reportId: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const session = await requireTenantSession();
    const updated = await withdrawAssessmentReport(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    revalidatePath('/dashboard/assessments');
    revalidatePath(`/dashboard/assessments/${reportId}`);
    return { success: true as const, data: updated };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to withdraw report' };
  }
}

export async function approveReportAction(reportId: string, managerComments?: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const session = await requireTenantSession();
    const updated = await approveAssessmentReport(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!,
      managerComments
    );
    revalidatePath('/dashboard/assessments');
    revalidatePath(`/dashboard/assessments/${reportId}`);
    return { success: true as const, data: updated };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to approve report' };
  }
}

export async function rejectReportAction(reportId: string, rejectionReason: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    if (!rejectionReason || !rejectionReason.trim()) {
      return { success: false as const, error: 'A rejection reason is required.' };
    }
    const session = await requireTenantSession();
    const updated = await rejectAssessmentReport(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!,
      rejectionReason
    );
    revalidatePath('/dashboard/assessments');
    revalidatePath(`/dashboard/assessments/${reportId}`);
    return { success: true as const, data: updated };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to reject report' };
  }
}

export async function deleteReportAction(reportId: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const session = await requireTenantSession();
    await deleteAssessmentReport(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    revalidatePath('/dashboard/assessments');
    return { success: true as const };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to delete report' };
  }
}

export async function sendReportToParentAction(reportId: string) {
  try {
    z.string().uuid('Invalid report ID').parse(reportId);
    const session = await requireTenantSession();
    const result = await sendAssessmentReportToParent(
      reportId,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    if (!result.success) {
      return { success: false as const, error: result.error || 'Failed to dispatch report' };
    }
    revalidatePath('/dashboard/assessments');
    revalidatePath(`/dashboard/assessments/${reportId}`);
    return { success: true as const };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to send report' };
  }
}

export async function bulkApproveReportsAction(reportIds: string[]) {
  try {
    const session = await requireTenantSession();
    const results = await bulkApproveAssessmentReports(
      reportIds,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    revalidatePath('/dashboard/assessments');
    return { success: true as const, results };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to bulk approve' };
  }
}

export async function bulkSendReportsAction(reportIds: string[]) {
  try {
    const session = await requireTenantSession();
    const results = await bulkSendAssessmentReports(
      reportIds,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    revalidatePath('/dashboard/assessments');
    return { success: true as const, results };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : 'Failed to bulk send' };
  }
}
