import { getCurrentParent } from '@/lib/parent-auth';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Download,
  GraduationCap,
  School,
  Calendar,
  CheckCircle2,
  FileText,
  Star,
  Sparkles
} from 'lucide-react';
import { getParentVisibleAssessmentReports } from '@/lib/assessment-reports';
import { getWorkingLevelBadge } from '@/features/assessment-reports/components/AssessmentReportsHub';
import { EmptyState } from '@/components/ui/EmptyState';

export const metadata = {
  title: 'Academic Reports | Parent Portal',
  description: 'View and download official academic assessment reports for your children.',
};

export default async function ParentPortalReportsPage(props: {
  searchParams: Promise<{ childId?: string; subject?: string }>;
}) {
  const parent = await getCurrentParent();

  if (!parent) {
    redirect('/portal/login');
  }

  const { childId, subject } = await props.searchParams;

  const allReports = await getParentVisibleAssessmentReports(
    parent.id,
    parent.organisationId
  ).catch(() => []);

  // Filter by child or subject if requested in URL
  const filteredReports = allReports.filter((r) => {
    if (childId && r.childId !== childId) return false;
    if (subject && r.subject.toLowerCase() !== subject.toLowerCase()) return false;
    return true;
  });

  return (
    <div className="min-h-screen bg-page text-text pb-16">
      {/* Top Header */}
      <header className="bg-surface border-b border-border sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <Link
            href="/portal"
            className="inline-flex items-center gap-2 text-sm font-semibold text-text-muted hover:text-text transition-colors min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to Portal Home</span>
          </Link>

          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-accent-soft text-accent border border-accent/20">
              {parent.firstName}&apos;s Family
            </span>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-8 space-y-8">
        <div>
          <div className="flex items-center gap-2.5 mb-2">
            <div className="w-10 h-10 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
              <GraduationCap className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-text tracking-tight">
                Academic Assessment Reports
              </h1>
              <p className="text-sm text-text-muted mt-0.5">
                Official termly progress reports, working levels, tutor commentary, and downloadable PDFs.
              </p>
            </div>
          </div>
        </div>

        {/* Children Filter Pills */}
        {parent.children && parent.children.length > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Filter by child">
            <Link
              href="/portal/reports"
              className={`px-4 py-2 min-h-[44px] rounded-xl text-xs font-semibold transition-all inline-flex items-center justify-center ${
                !childId
                  ? 'bg-accent text-on-accent shadow-xs'
                  : 'bg-surface border border-border text-text-muted hover:text-text'
              }`}
            >
              All Children ({allReports.length})
            </Link>
            {parent.children.map((ch) => {
              const isSelected = childId === ch.id;
              const count = allReports.filter((r) => r.childId === ch.id).length;
              return (
                <Link
                  key={ch.id}
                  href={`/portal/reports?childId=${ch.id}`}
                  className={`px-4 py-2 min-h-[44px] rounded-xl text-xs font-semibold transition-all inline-flex items-center justify-center ${
                    isSelected
                      ? 'bg-accent text-on-accent shadow-xs'
                      : 'bg-surface border border-border text-text-muted hover:text-text'
                  }`}
                >
                  {ch.firstName} ({count})
                </Link>
              );
            })}
          </div>
        )}

        {/* Reports List */}
        {filteredReports.length === 0 ? (
          <div className="bg-surface border border-border rounded-2xl p-10 text-center">
            <EmptyState
              icon={<GraduationCap className="w-12 h-12 text-text-muted" aria-hidden="true" />}
              title="No assessment reports published yet"
              description="When your centre tutors complete academic assessments and termly reviews, the official reports will appear here for you to read and download as PDFs."
              action={
                <Link
                  href="/portal"
                  className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-accent text-on-accent font-semibold text-sm hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  Return to Dashboard
                </Link>
              }
            />
          </div>
        ) : (
          <div className="space-y-6">
            {filteredReports.map((report) => (
              <article
                key={report.id}
                className="bg-surface border border-border rounded-2xl p-6 sm:p-8 shadow-xs hover:border-accent/30 transition-all space-y-6"
                aria-labelledby={`report-heading-${report.id}`}
              >
                {/* Header & Badges */}
                <div className="border-b border-border pb-5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 mb-2 flex-wrap">
                      <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-accent-soft text-accent border border-accent/20">
                        {report.childFirstName} {report.childLastName}
                      </span>
                      <span className="text-xs font-medium text-text-muted">
                        Year: {report.childSchoolYear}
                      </span>
                      <span className="text-xs font-medium text-text-muted flex items-center gap-1">
                        <School className="w-3 h-3" aria-hidden="true" />
                        {report.centreName}
                      </span>
                    </div>

                    <h2 id={`report-heading-${report.id}`} className="text-xl sm:text-2xl font-bold text-text">
                      {report.subject} — {report.reportType}
                    </h2>

                    <div className="text-xs text-text-secondary mt-1 flex items-center gap-3">
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-text-muted" aria-hidden="true" />
                        Assessment Date: <strong>{report.assessmentDate}</strong>
                      </span>
                      <span>•</span>
                      <span>Tutor: <strong>{report.authorName || 'Tutor'}</strong></span>
                    </div>
                  </div>

                  {/* PDF Download Button */}
                  <div className="shrink-0">
                    <a
                      href={`/api/assessment-reports/${report.id}/pdf`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-accent text-on-accent text-sm font-semibold hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-accent shadow-xs transition-all"
                      aria-label={`Download official PDF report for ${report.childFirstName} ${report.childLastName}`}
                    >
                      <Download className="w-4 h-4" aria-hidden="true" />
                      <span>Download Official PDF</span>
                    </a>
                  </div>
                </div>

                {/* Score & Metrics Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                  <div className="p-3.5 rounded-xl bg-surface-elevated/40 border border-border">
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">Working Level</div>
                    <div className="mt-1.5">{getWorkingLevelBadge(report.workingLevel)}</div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-surface-elevated/40 border border-border">
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">Score</div>
                    <div className="text-lg font-extrabold text-text mt-1">
                      {report.assessmentScore != null ? `${report.assessmentScore}%` : 'Not scored'}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-surface-elevated/40 border border-border">
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">Homework</div>
                    <div className="text-sm font-bold text-text mt-1.5">{report.homeworkCompletion || 'Good'}</div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-surface-elevated/40 border border-border">
                    <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">Engagement</div>
                    <div className="text-sm font-bold text-text mt-1.5">{report.behaviourEngagement || 'Good'}</div>
                  </div>
                </div>

                {/* Narrative Sections */}
                <div className="space-y-4 pt-2 text-sm divide-y divide-border">
                  {report.topicsCovered && (
                    <div className="pt-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-1">
                        Topics Covered
                      </h3>
                      <p className="text-text leading-relaxed whitespace-pre-wrap">{report.topicsCovered}</p>
                    </div>
                  )}

                  {report.strengths && (
                    <div className="pt-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-success mb-1">
                        Key Strengths &amp; Accomplishments
                      </h3>
                      <p className="text-text leading-relaxed whitespace-pre-wrap">{report.strengths}</p>
                    </div>
                  )}

                  {report.areasForImprovement && (
                    <div className="pt-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-warning mb-1">
                        Areas for Growth &amp; Development
                      </h3>
                      <p className="text-text leading-relaxed whitespace-pre-wrap">{report.areasForImprovement}</p>
                    </div>
                  )}

                  {report.recommendations && (
                    <div className="pt-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-info mb-1">
                        Tutor Next Steps &amp; Recommendations
                      </h3>
                      <p className="text-text leading-relaxed whitespace-pre-wrap">{report.recommendations}</p>
                    </div>
                  )}

                  {report.tutorFeedback && (
                    <div className="pt-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-1">
                        Tutor Comments
                      </h3>
                      <p className="text-text leading-relaxed whitespace-pre-wrap">{report.tutorFeedback}</p>
                    </div>
                  )}

                  {report.managerComments && (
                    <div className="pt-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-accent mb-1">
                        Centre Manager Remarks
                      </h3>
                      <p className="text-text leading-relaxed whitespace-pre-wrap">{report.managerComments}</p>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
