import { requireTenantSession } from '@/lib/session';
import { redirect, notFound } from 'next/navigation';
import { getUserAccessibleCentres } from '@/lib/permissions';
import {
  getEnrolledStudentsForStaff,
  getAssessmentReportById,
} from '@/lib/assessment-reports';
import AssessmentReportWizard from '@/features/assessment-reports/components/AssessmentReportWizard';
import { type AssessmentReportItem } from '@/features/assessment-reports/components/AssessmentReportsHub';

export const metadata = {
  title: 'New Assessment Report | SprintScale CMS',
  description: 'Author a new academic assessment report for an enrolled student.',
};

export default async function NewAssessmentPage(props: {
  searchParams: Promise<{ edit?: string }>;
}) {
  const session = await requireTenantSession();

  // Front desk cannot create assessment reports
  if (session.user.role === 'FRONT_DESK') {
    redirect('/dashboard/assessments');
  }

  const { edit: editId } = await props.searchParams;
  const accessibleCentres = await getUserAccessibleCentres(session.user.id);
  const enrolledStudents = await getEnrolledStudentsForStaff(
    session.user.id,
    session.user.role,
    session.user.organisationId!
  );

  let initialReport: AssessmentReportItem | null = null;
  if (editId) {
    const raw = await getAssessmentReportById(
      editId,
      session.user.id,
      session.user.role,
      session.user.organisationId!
    );
    if (raw) {
      initialReport = {
        ...raw,
        createdAt: raw.createdAt.toISOString(),
        updatedAt: raw.updatedAt.toISOString(),
        submittedAt: raw.submittedAt ? raw.submittedAt.toISOString() : null,
        approvedAt: raw.approvedAt ? raw.approvedAt.toISOString() : null,
        sentAt: raw.sentAt ? raw.sentAt.toISOString() : null,
      };
    }
  }

  return (
    <div className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
      <AssessmentReportWizard
        initialReport={initialReport}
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
