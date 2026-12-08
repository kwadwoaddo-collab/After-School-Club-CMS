import { requireTenantSession } from '@/lib/session';
import { getUserAccessibleCentres } from '@/lib/permissions';
import { getAssessmentReports } from '@/lib/assessment-reports';
import AssessmentReportsHub, { type AssessmentReportItem } from '@/features/assessment-reports/components/AssessmentReportsHub';

export const metadata = {
  title: 'Assessment Reports | SprintScale CMS',
  description: 'Manage, write, and review student assessment reports.',
};

export default async function AssessmentsPage() {
  const session = await requireTenantSession();
  const accessibleCentres = await getUserAccessibleCentres(session.user.id);
  const rawReports = await getAssessmentReports(
    session.user.id,
    session.user.role,
    session.user.organisationId!
  );

  // Serialize dates for client component
  const initialReports: AssessmentReportItem[] = rawReports.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
    approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
    sentAt: r.sentAt ? r.sentAt.toISOString() : null,
  }));

  return (
    <div className="max-w-7xl mx-auto py-6 px-4 sm:px-6 lg:px-8">
      <AssessmentReportsHub
        initialReports={initialReports}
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
