import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { assessmentReports, centres, children, parents, users } from '@/db/schema';
import { getApiSession } from '@/lib/session';
import { getUserAccessibleCentreIds } from '@/lib/permissions';
import { getCurrentParent } from '@/lib/parent-auth';
import { renderAssessmentReportPdfBuffer, type AssessmentReportPdfData } from '@/lib/pdf/assessment-report-pdf';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Assessment report not found.' }, { status: 404 });
  }

  const staffSession = await getApiSession();
  const parentSession = await getCurrentParent();

  if (!staffSession && !parentSession) {
    return NextResponse.json({ error: 'Sign in to access assessment reports.' }, { status: 401 });
  }

  // Fetch report details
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
      childParentId: children.parentId,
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
      approvedBy: assessmentReports.approvedBy,
      parentFirstName: parents.firstName,
      parentLastName: parents.lastName,
    })
    .from(assessmentReports)
    .innerJoin(centres, eq(assessmentReports.centreId, centres.id))
    .innerJoin(children, eq(assessmentReports.childId, children.id))
    .leftJoin(parents, eq(children.parentId, parents.id))
    .where(
      and(
        eq(assessmentReports.id, id),
        isNull(centres.archivedAt),
        isNull(children.deletedAt)
      )
    );

  if (!report) {
    return NextResponse.json({ error: 'Assessment report not found.' }, { status: 404 });
  }

  let isAuthorized = false;

  // 1. Check Staff Access
  if (staffSession?.user?.id && staffSession.user.organisationId === report.organisationId) {
    if (staffSession.user.role === 'ORG_OWNER') {
      isAuthorized = true;
    } else {
      const accessibleCentres = await getUserAccessibleCentreIds(staffSession.user.id);
      if (accessibleCentres.includes(report.centreId)) {
        if (staffSession.user.role === 'FRONT_DESK') {
          // Front desk can only download approved/sent reports
          if (['approved', 'sent'].includes(report.status)) {
            isAuthorized = true;
          }
        } else if (staffSession.user.role === 'TUTOR') {
          // Tutors can only download approved/sent reports or their own draft/submitted/rejected reports
          if (!['approved', 'sent'].includes(report.status) && report.createdBy !== staffSession.user.id) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
          }
          isAuthorized = true;
        } else {
          isAuthorized = true;
        }
      }
    }
  }

  // 2. Check Parent Access
  if (!isAuthorized && parentSession?.id && parentSession.organisationId === report.organisationId) {
    // Parent can only view approved or sent reports for their own children
    const parentChildrenIds = (parentSession.children || []).map((c) => c.id);
    if (parentChildrenIds.includes(report.childId) && ['approved', 'sent'].includes(report.status)) {
      isAuthorized = true;
    }
  }

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Assessment report not found.' }, { status: 404 });
  }

  // Fetch approver name if approvedBy is present
  let approverName: string | null = null;
  if (report.approvedBy) {
    const [approver] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, report.approvedBy));
    approverName = approver?.name || approver?.email || null;
  }

  const studentFullName = `${report.childFirstName} ${report.childLastName}`.trim();
  // UK GDPR: Redact parent PII if accessed by TUTOR
  const isTutor = staffSession?.user?.role === 'TUTOR';
  const parentFullName = isTutor
    ? '—'
    : ([report.parentFirstName, report.parentLastName].filter(Boolean).join(' ') || 'Parent/Guardian');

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
      name: approverName,
    },
  };

  const pdfBuffer = await renderAssessmentReportPdfBuffer(pdfData);
  const cleanFilename = `Assessment_Report_${studentFullName.replace(/[^a-zA-Z0-9_-]/g, '_')}_${report.assessmentDate}.pdf`;

  return new Response(new Uint8Array(pdfBuffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdfBuffer.length),
      'Content-Disposition': `inline; filename="${cleanFilename}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'self'",
      'Referrer-Policy': 'no-referrer',
    },
  });
}
