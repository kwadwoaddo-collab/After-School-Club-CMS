import { requireTenantSession } from '@/lib/session';
import { z } from 'zod';
import { notFound } from 'next/navigation';
import {
  getAssessmentReportById,
  getEnrolledStudentsForStaff
} from '@/lib/assessment-reports';
import { getUserAccessibleCentres } from '@/lib/permissions';
import AssessmentReportDetail from '@/features/assessment-reports/components/AssessmentReportDetail';
import AssessmentReportWizard from '@/features/assessment-reports/components/AssessmentReportWizard';
import { type AssessmentReportItem } from '@/features/assessment-reports/components/AssessmentReportsHub';

export const metadata = {
  title: 'Assessment Report Details | SprintScale CMS',
  description: 'View and manage student assessment report.',
};

export default async function AssessmentDetailPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const session = await requireTenantSession();
  const { id } = await props.params;
  const { mode } = await props.searchParams;

  if (!z.string().uuid().safeParse(id).success) {
    notFound();
  }

  const raw = await getAssessmentReportById(
    id,
    session.user.id,
    session.user.role,
    session.user.organisationId!
  );

  if (!raw) {
    notFound();
  }

  const report: AssessmentReportItem = {
    ...raw,
    createdAt: raw.createdAt.toISOString(),
    updatedAt: raw.updatedAt.toISOString(),
    submittedAt: raw.submittedAt ? raw.submittedAt.toISOString() : null,
    approvedAt: raw.approvedAt ? raw.approvedAt.toISOString() : null,
    sentAt: raw.sentAt ? raw.sentAt.toISOString() : null,
  };

  // If in draft or rejected mode, and user requests edit mode or is author resuming draft
  const isAuthor = raw.createdBy === session.user.id;
  const isManagerOrOwner = session.user.role === 'MANAGER' || session.user.role === 'ORG_OWNER';
  const isEditableStatus = raw.status === 'draft' || raw.status === 'rejected' || (isManagerOrOwner && raw.status === 'submitted');

  if (mode === 'edit' && (isAuthor || isManagerOrOwner) && session.user.role !== 'FRONT_DESK' && isEditableStatus) {
    const accessibleCentres = await getUserAccessibleCentres(session.user.id);
    const enrolledStudents = await getEnrolledStudentsForStaff(
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );

    return (
      <div className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
        <AssessmentReportWizard
          initialReport={report}
          enrolledStudents={enrolledStudents}
          currentUser={{
            id: session.user.id,
            name: session.user.name,
            email: session.user.email,
            role: session.user.role,
          }}
          centres={accessibleCentres}
        />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
      <AssessmentReportDetail
        report={report}
        currentUser={{
          id: session.user.id,
          name: session.user.name,
          email: session.user.email,
          role: session.user.role,
        }}
      />
    </div>
  );
}
