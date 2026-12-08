'use client';

import React, { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Download,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Send,
  Edit,
  Trash2,
  Undo2,
  School,
  User,
  GraduationCap,
  Sparkles,
  Check,
  X
} from 'lucide-react';
import {
  type AssessmentReportItem,
  getWorkingLevelBadge,
  getStatusBadge
} from './AssessmentReportsHub';
import {
  approveReportAction,
  rejectReportAction,
  withdrawReportAction,
  sendReportToParentAction,
  deleteReportAction
} from '@/features/assessment-reports/actions';
import { Button } from '@/components/ui/Button';

interface AssessmentReportDetailProps {
  report: AssessmentReportItem;
  currentUser: {
    id: string;
    name?: string | null;
    email: string;
    role: 'ORG_OWNER' | 'MANAGER' | 'FRONT_DESK' | 'TUTOR';
  };
}

export default function AssessmentReportDetail({
  report: initialReport,
  currentUser,
}: AssessmentReportDetailProps) {
  const router = useRouter();
  const [report, setReport] = useState<AssessmentReportItem>(initialReport);
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Modals state
  const [showRejectModal, setShowRejectModal] = useState<boolean>(false);
  const [rejectionReason, setRejectionReason] = useState<string>('');
  const [showApproveModal, setShowApproveModal] = useState<boolean>(false);
  const [managerComments, setManagerComments] = useState<string>(report.managerComments || '');

  const role = currentUser.role;
  const isTutor = role === 'TUTOR';
  const isFrontDesk = role === 'FRONT_DESK';
  const isManagerOrOwner = role === 'MANAGER' || role === 'ORG_OWNER';
  const isAuthor = report.createdBy === currentUser.id;

  const handleWithdraw = () => {
    setErrorMsg(null);
    startTransition(async () => {
      const res = await withdrawReportAction(report.id);
      if (res.success) {
        setReport((prev) => ({ ...prev, status: 'draft' }));
        setSuccessMsg('Report withdrawn to draft. You can now edit and resubmit.');
        router.refresh();
      } else {
        setErrorMsg(res.error || 'Failed to withdraw report.');
      }
    });
  };

  const handleApprove = () => {
    setErrorMsg(null);
    startTransition(async () => {
      const res = await approveReportAction(report.id, managerComments);
      if (res.success) {
        setReport((prev) => ({
          ...prev,
          status: 'approved',
          managerComments: managerComments || prev.managerComments,
        }));
        setSuccessMsg('Report approved successfully.');
        setShowApproveModal(false);
        router.refresh();
      } else {
        setErrorMsg(res.error || 'Failed to approve report.');
      }
    });
  };

  const handleReject = () => {
    if (!rejectionReason.trim()) {
      setErrorMsg('Please enter a rejection reason.');
      return;
    }
    setErrorMsg(null);
    startTransition(async () => {
      const res = await rejectReportAction(report.id, rejectionReason.trim());
      if (res.success) {
        setReport((prev) => ({
          ...prev,
          status: 'rejected',
          rejectionReason: rejectionReason.trim(),
        }));
        setSuccessMsg('Report rejected and returned to tutor for revision.');
        setShowRejectModal(false);
        setRejectionReason('');
        router.refresh();
      } else {
        setErrorMsg(res.error || 'Failed to reject report.');
      }
    });
  };

  const handleSendToParent = () => {
    setErrorMsg(null);
    startTransition(async () => {
      const res = await sendReportToParentAction(report.id);
      if (res.success) {
        setReport((prev) => ({ ...prev, status: 'sent' }));
        setSuccessMsg('Report officially dispatched to parent and published to Parent Portal.');
        router.refresh();
      } else {
        setErrorMsg(res.error || 'Failed to send report.');
      }
    });
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Breadcrumb Navigation */}
      <div className="flex items-center justify-between">
        <Link
          href="/dashboard/assessments"
          className="inline-flex items-center gap-2 min-h-[44px] text-sm font-semibold text-text-muted hover:text-text transition-colors focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to Assessments Hub</span>
        </Link>

        {/* PDF Download Button */}
        {(['approved', 'sent'].includes(report.status) || (!isFrontDesk && ['draft', 'submitted', 'rejected'].includes(report.status))) && (
          <a
            href={`/api/assessment-reports/${report.id}/pdf`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-surface border border-border text-sm font-semibold text-text hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-accent shadow-xs"
          >
            <Download className="w-4 h-4 text-accent" aria-hidden="true" />
            <span>{['approved', 'sent'].includes(report.status) ? 'Download Official PDF' : 'Download Draft Preview PDF'}</span>
          </a>
        )}
      </div>

      {/* Notifications */}
      {successMsg && (
        <div
          role="status"
          className="p-4 rounded-xl bg-success-soft border border-success/30 text-success text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-success hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss message"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-danger-soft border border-danger/30 text-danger text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-danger hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss alert"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Rejection Alert Banner */}
      {report.status === 'rejected' && report.rejectionReason && (
        <div
          role="alert"
          className="p-5 rounded-2xl bg-danger-soft border border-danger text-danger space-y-2 shadow-xs"
        >
          <div className="flex items-center gap-2 font-bold text-base">
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>Report Needs Revision</span>
          </div>
          <p className="text-sm leading-relaxed pl-7">
            <strong>Manager Feedback:</strong> {report.rejectionReason}
          </p>
          {isTutor && isAuthor && (
            <div className="pt-2 pl-7">
              <Link
                href={`/dashboard/assessments/new?edit=${report.id}`}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-danger text-on-accent text-sm font-semibold hover:bg-danger/90 focus-visible:outline-2 focus-visible:outline-danger"
              >
                <Edit className="w-4 h-4" aria-hidden="true" />
                <span>Revise &amp; Resubmit Report</span>
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Status Timeline Bar */}
      <div className="bg-surface border border-border rounded-2xl p-5 shadow-xs">
        <h2 className="text-xs font-bold text-text-secondary uppercase tracking-wider mb-4">
          Report Status &amp; Audit Trail
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          {/* Step 1: Draft */}
          <div className="p-3 rounded-xl bg-surface-elevated/40 border border-border">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-text">1. Created</span>
              <Check className="w-4 h-4 text-success" aria-hidden="true" />
            </div>
            <div className="text-xs text-text-muted mt-1">{report.assessmentDate}</div>
            <div className="text-[11px] text-text-secondary mt-0.5 font-medium">By {report.authorName || 'Tutor'}</div>
          </div>

          {/* Step 2: Submitted */}
          <div className={`p-3 rounded-xl border ${
            report.status !== 'draft' ? 'bg-surface-elevated/40 border-border' : 'bg-surface/20 border-border/50 opacity-60'
          }`}>
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-text">2. Submitted</span>
              {report.status !== 'draft' ? <Check className="w-4 h-4 text-success" aria-hidden="true" /> : <Clock className="w-4 h-4 text-text-muted" aria-hidden="true" />}
            </div>
            <div className="text-xs text-text-muted mt-1">
              {report.submittedAt ? new Date(report.submittedAt).toLocaleDateString() : 'Pending'}
            </div>
            <div className="text-[11px] text-text-secondary mt-0.5 font-medium">Quality Review</div>
          </div>

          {/* Step 3: Approved / Rejected */}
          <div className={`p-3 rounded-xl border ${
            report.status === 'approved' || report.status === 'sent'
              ? 'bg-success-soft/20 border-success/30'
              : report.status === 'rejected'
              ? 'bg-danger-soft/20 border-danger/30'
              : 'bg-surface/20 border-border/50 opacity-60'
          }`}>
            <div className="flex items-center justify-between text-xs font-bold">
              <span className={report.status === 'rejected' ? 'text-danger' : 'text-text'}>
                3. {report.status === 'rejected' ? 'Rejected' : 'Approved'}
              </span>
              {report.status === 'approved' || report.status === 'sent' ? (
                <Check className="w-4 h-4 text-success" aria-hidden="true" />
              ) : report.status === 'rejected' ? (
                <AlertTriangle className="w-4 h-4 text-danger" aria-hidden="true" />
              ) : (
                <Clock className="w-4 h-4 text-text-muted" aria-hidden="true" />
              )}
            </div>
            <div className="text-xs text-text-muted mt-1">
              {report.approvedAt ? new Date(report.approvedAt).toLocaleDateString() : report.status === 'rejected' ? 'Needs Revision' : 'Pending'}
            </div>
            <div className="text-[11px] text-text-secondary mt-0.5 font-medium">Manager Sign-Off</div>
          </div>

          {/* Step 4: Sent */}
          <div className={`p-3 rounded-xl border ${
            report.status === 'sent' ? 'bg-accent-soft/30 border-accent/30' : 'bg-surface/20 border-border/50 opacity-60'
          }`}>
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-text">4. Published</span>
              {report.status === 'sent' ? <Check className="w-4 h-4 text-accent" aria-hidden="true" /> : <Clock className="w-4 h-4 text-text-muted" aria-hidden="true" />}
            </div>
            <div className="text-xs text-text-muted mt-1">
              {report.sentAt ? new Date(report.sentAt).toLocaleDateString() : 'Portal Release'}
            </div>
            <div className="text-[11px] text-text-secondary mt-0.5 font-medium">Parent Portal Active</div>
          </div>
        </div>
      </div>

      {/* Official Report Card Preview */}
      <div className="bg-surface border border-border rounded-2xl p-6 sm:p-8 shadow-xs space-y-6">
        {/* Header Strip */}
        <div className="border-b border-border pb-5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-bold text-accent uppercase tracking-wider">SprintScale Academic Assessment</span>
              {getStatusBadge(report.status)}
            </div>
            <h1 className="text-2xl font-extrabold text-text">
              {report.childFirstName} {report.childLastName}
            </h1>
            <div className="text-xs text-text-muted flex items-center gap-2 mt-1">
              <span>School Year: <strong>{report.childSchoolYear}</strong></span>
              <span>•</span>
              <span className="flex items-center gap-1">
                <School className="w-3.5 h-3.5" aria-hidden="true" />
                {report.centreName}
              </span>
            </div>
          </div>

          <div className="sm:text-right">
            <div className="text-lg font-bold text-text">{report.subject}</div>
            <div className="text-xs text-text-muted">{report.reportType}</div>
            <div className="text-xs text-text-secondary mt-0.5 font-medium">Date: {report.assessmentDate}</div>
            <div className="text-xs text-text-muted mt-0.5">Author: {report.authorName || 'Tutor'}</div>
          </div>
        </div>

        {/* Key Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
          <div className="p-4 rounded-xl bg-surface-elevated/40 border border-border">
            <div className="text-xs text-text-muted font-bold uppercase">Working Level</div>
            <div className="mt-2">{getWorkingLevelBadge(report.workingLevel)}</div>
          </div>

          <div className="p-4 rounded-xl bg-surface-elevated/40 border border-border">
            <div className="text-xs text-text-muted font-bold uppercase">Score</div>
            <div className="text-xl font-bold text-text mt-1.5">
              {report.assessmentScore != null ? `${report.assessmentScore}%` : '—'}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-surface-elevated/40 border border-border">
            <div className="text-xs text-text-muted font-bold uppercase">Homework</div>
            <div className="text-sm font-semibold text-text mt-2">
              {report.homeworkCompletion || 'Good'}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-surface-elevated/40 border border-border">
            <div className="text-xs text-text-muted font-bold uppercase">Engagement</div>
            <div className="text-sm font-semibold text-text mt-2">
              {report.behaviourEngagement || 'Good'}
            </div>
          </div>
        </div>

        {/* Detailed Narrative Sections */}
        <div className="space-y-6 pt-2 divide-y divide-border">
          {report.topicsCovered && (
            <div className="pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-2">
                Topics Covered
              </h3>
              <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                {report.topicsCovered}
              </p>
            </div>
          )}

          {report.strengths && (
            <div className="pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-success mb-2">
                Key Strengths &amp; Achievements
              </h3>
              <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                {report.strengths}
              </p>
            </div>
          )}

          {report.areasForImprovement && (
            <div className="pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-warning mb-2">
                Areas for Focus &amp; Improvement
              </h3>
              <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                {report.areasForImprovement}
              </p>
            </div>
          )}

          {report.recommendations && (
            <div className="pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-info mb-2">
                Tutor Recommendations &amp; Home Practice
              </h3>
              <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                {report.recommendations}
              </p>
            </div>
          )}

          {report.tutorFeedback && (
            <div className="pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted mb-2">
                Tutor Summary Comments
              </h3>
              <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                {report.tutorFeedback}
              </p>
            </div>
          )}

          {report.managerComments && (
            <div className="pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-accent mb-2">
                Centre Manager Remarks
              </h3>
              <p className="text-sm text-text leading-relaxed whitespace-pre-wrap">
                {report.managerComments}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Sticky Action Bar */}
      <div className="bg-surface border border-border rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-text-muted">
          Current status: <strong className="text-text capitalize">{report.status}</strong>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Tutor Controls */}
          {isTutor && isAuthor && (
            <>
              {report.status === 'draft' && (
                <Link
                  href={`/dashboard/assessments/new?edit=${report.id}`}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-accent text-on-accent text-sm font-semibold hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-2"
                >
                  <Edit className="w-4 h-4" aria-hidden="true" />
                  <span>Resume &amp; Edit Draft</span>
                </Link>
              )}

              {report.status === 'rejected' && (
                <Link
                  href={`/dashboard/assessments/new?edit=${report.id}`}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-danger text-on-accent text-sm font-semibold hover:bg-danger/90 focus-visible:outline-2 focus-visible:outline-danger inline-flex items-center gap-2"
                >
                  <Edit className="w-4 h-4" aria-hidden="true" />
                  <span>Revise &amp; Resubmit</span>
                </Link>
              )}

              {report.status === 'submitted' && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleWithdraw}
                  disabled={isPending}
                  className="min-h-[44px] gap-2"
                >
                  <Undo2 className="w-4 h-4" aria-hidden="true" />
                  <span>Withdraw to Draft</span>
                </Button>
              )}
            </>
          )}

          {/* Manager & Org Owner Controls */}
          {isManagerOrOwner && (
            <>
              {report.status === 'submitted' && (
                <>
                  <Button
                    type="button"
                    variant="default"
                    onClick={() => setShowApproveModal(true)}
                    disabled={isPending}
                    className="min-h-[44px] gap-2 bg-success hover:bg-success/90 text-on-accent font-semibold px-5"
                  >
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span>Approve Report</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setShowRejectModal(true);
                      setRejectionReason('');
                    }}
                    disabled={isPending}
                    className="min-h-[44px] gap-2 text-danger hover:bg-danger-soft border-danger/30 font-semibold"
                  >
                    <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                    <span>Reject</span>
                  </Button>
                </>
              )}

              {report.status === 'approved' && (
                <Button
                  type="button"
                  variant="default"
                  onClick={handleSendToParent}
                  disabled={isPending}
                  className="min-h-[44px] gap-2 bg-accent hover:bg-accent/90 text-on-accent font-semibold px-5"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Send to Parent &amp; Publish</span>
                </Button>
              )}
            </>
          )}

          {/* Download PDF button */}
          {(['approved', 'sent'].includes(report.status) || (!isFrontDesk && ['draft', 'submitted', 'rejected'].includes(report.status))) && (
            <a
              href={`/api/assessment-reports/${report.id}/pdf`}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-4 py-2 rounded-xl bg-surface border border-border text-sm font-semibold text-text hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-2"
            >
              <Download className="w-4 h-4 text-accent" aria-hidden="true" />
              <span>{['approved', 'sent'].includes(report.status) ? 'Download Official PDF' : 'Download Draft Preview PDF'}</span>
            </a>
          )}
        </div>
      </div>

      {/* Reject Modal */}
      {showRejectModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="detail-reject-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
        >
          <div className="bg-surface rounded-2xl max-w-lg w-full p-6 border border-border shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="detail-reject-title" className="text-lg font-bold text-text flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-danger" aria-hidden="true" />
                Reject Assessment Report
              </h2>
              <button
                type="button"
                onClick={() => setShowRejectModal(false)}
                className="text-text-muted hover:text-text p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-text-secondary leading-relaxed">
              Provide feedback explaining the required revisions for{' '}
              <strong>{report.authorName || 'the tutor'}</strong>.
            </p>

            <div>
              <label htmlFor="detail-reject-reason" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Rejection Reason <span className="text-danger">*</span>
              </label>
              <textarea
                id="detail-reject-reason"
                rows={4}
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g. Please add specific areas for improvement and clarify the homework score..."
                className="w-full p-3 rounded-xl bg-surface-elevated border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-danger"
                required
                autoFocus
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowRejectModal(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-text-secondary hover:text-text hover:bg-surface-elevated"
              >
                Cancel
              </button>
              <Button
                variant="default"
                onClick={handleReject}
                disabled={isPending || !rejectionReason.trim()}
                className="min-h-[44px] bg-danger hover:bg-danger/90 text-on-accent font-semibold px-5"
              >
                {isPending ? 'Rejecting...' : 'Confirm Rejection'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Approve Modal */}
      {showApproveModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="detail-approve-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
        >
          <div className="bg-surface rounded-2xl max-w-lg w-full p-6 border border-border shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="detail-approve-title" className="text-lg font-bold text-text flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-success" aria-hidden="true" />
                Approve Assessment Report
              </h2>
              <button
                type="button"
                onClick={() => setShowApproveModal(false)}
                className="text-text-muted hover:text-text p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-text-secondary leading-relaxed">
              Confirm approval for <strong>{report.childFirstName} {report.childLastName}</strong> ({report.subject} · {report.reportType}).
            </p>

            <div>
              <label htmlFor="detail-manager-comments" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Manager Comments (Optional)
              </label>
              <textarea
                id="detail-manager-comments"
                rows={3}
                value={managerComments}
                onChange={(e) => setManagerComments(e.target.value)}
                placeholder="Optional manager comments to be printed on the official PDF..."
                className="w-full p-3 rounded-xl bg-surface-elevated border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowApproveModal(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-text-secondary hover:text-text hover:bg-surface-elevated"
              >
                Cancel
              </button>
              <Button
                variant="default"
                onClick={handleApprove}
                disabled={isPending}
                className="min-h-[44px] bg-success hover:bg-success/90 text-on-accent font-semibold px-5"
              >
                {isPending ? 'Approving...' : 'Confirm Approval'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export { AssessmentReportDetail };
