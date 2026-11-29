'use client';

import React, { useState, useMemo, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  FileText,
  Plus,
  Search,
  CheckCircle2,
  Clock,
  AlertCircle,
  Send,
  Download,
  Trash2,
  Eye,
  Undo2,
  Check,
  X,
  FileCheck2,
  School,
  User,
  AlertTriangle,
  FileSpreadsheet
} from 'lucide-react';
import { useCentreFilter } from '@/components/dashboard/CentreFilterContext';
import {
  approveReportAction,
  rejectReportAction,
  withdrawReportAction,
  deleteReportAction,
  sendReportToParentAction,
  bulkApproveReportsAction,
  bulkSendReportsAction,
} from '@/features/assessment-reports/actions';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';

export interface AssessmentReportItem {
  id: string;
  organisationId: string;
  centreId: string;
  centreName: string;
  childId: string;
  childFirstName: string;
  childLastName: string;
  childSchoolYear: string;
  createdBy?: string | null;
  authorName: string;
  subject: string;
  reportType: string;
  assessmentDate: string;
  assessmentScore?: number | null;
  workingLevel: string;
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
  rejectionReason?: string | null;
  status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'sent';
  submittedAt?: string | Date | null;
  approvedAt?: string | Date | null;
  sentAt?: string | Date | null;
  createdAt: string | Date;
  updatedAt: string | Date;
  parentFirstName?: string | null;
  parentLastName?: string | null;
  parentEmail?: string | null;
}

interface AssessmentReportsHubProps {
  initialReports: AssessmentReportItem[];
  currentUser: {
    id: string;
    name?: string | null;
    email: string;
    role: 'ORG_OWNER' | 'MANAGER' | 'FRONT_DESK' | 'TUTOR';
  };
  centres: { id: string; name: string }[];
}

const SUBJECT_OPTIONS = [
  'Mathematics',
  'English',
  'Verbal Reasoning',
  'Non-Verbal Reasoning',
  'Science',
];

const REPORT_TYPE_OPTIONS = [
  'Initial Assessment',
  'Half-Termly',
  'Termly',
  'Mock Exam',
  'End of Year',
];

export function getWorkingLevelBadge(level: string) {
  switch (level) {
    case 'Excellent':
    case 'Above Expected Standard':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-semibold bg-success-soft text-success border border-success/20">{level}</span>;
    case 'At Expected Standard':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-semibold bg-info-soft text-info border border-info/20">{level}</span>;
    case 'Working Towards Expected':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-semibold bg-warning-soft text-warning border border-warning/20">{level}</span>;
    case 'Below Expected':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-semibold bg-danger-soft text-danger border border-danger/20">{level}</span>;
    default:
      return <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-surface-elevated text-text-muted border border-border">{level}</span>;
  }
}

export function getStatusBadge(status: AssessmentReportItem['status']) {
  switch (status) {
    case 'draft':
      return <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-surface-elevated text-text-muted border border-border">Draft</span>;
    case 'submitted':
      return <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-info-soft text-info border border-info/20">Awaiting Approval</span>;
    case 'rejected':
      return <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-danger-soft text-danger border border-danger/20">Needs Revision</span>;
    case 'approved':
      return <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-success-soft text-success border border-success/20">Approved</span>;
    case 'sent':
      return <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-accent-soft text-accent border border-accent/20">Sent to Parent</span>;
    default:
      return null;
  }
}

export default function AssessmentReportsHub({
  initialReports,
  currentUser,
  centres,
}: AssessmentReportsHubProps) {
  const router = useRouter();
  const [reports, setReports] = useState<AssessmentReportItem[]>(initialReports);
  const { selectedCentreId } = useCentreFilter();
  const [activeTab, setActiveTab] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');

  // Multi-select bulk state (Managers / Owners)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Modals state
  const [rejectModalReport, setRejectModalReport] = useState<AssessmentReportItem | null>(null);
  const [rejectionReason, setRejectionReason] = useState<string>('');
  const [approveModalReport, setApproveModalReport] = useState<AssessmentReportItem | null>(null);
  const [managerComments, setManagerComments] = useState<string>('');
  const [deleteModalReport, setDeleteModalReport] = useState<AssessmentReportItem | null>(null);

  const role = currentUser.role;
  const isTutor = role === 'TUTOR';
  const isFrontDesk = role === 'FRONT_DESK';
  const isManagerOrOwner = role === 'MANAGER' || role === 'ORG_OWNER';

  // Available tabs tailored to role
  const tabs = useMemo(() => {
    if (isTutor) {
      return [
        { id: 'all', label: 'All Reports' },
        { id: 'my_drafts', label: 'My Drafts' },
        { id: 'rejected', label: 'Needs Revision' },
        { id: 'submitted', label: 'Awaiting Approval' },
        { id: 'approved', label: 'Approved' },
        { id: 'sent', label: 'Sent to Parent' },
      ];
    }
    if (isFrontDesk) {
      return [
        { id: 'all', label: 'All Accessible' },
        { id: 'approved', label: 'Approved' },
        { id: 'sent', label: 'Sent to Parent' },
      ];
    }
    return [
      { id: 'all', label: 'All Reports' },
      { id: 'submitted', label: 'Awaiting Approval' },
      { id: 'approved', label: 'Approved' },
      { id: 'sent', label: 'Sent to Parent' },
      { id: 'rejected', label: 'Needs Revision' },
      { id: 'draft', label: 'Drafts' },
    ];
  }, [isTutor, isFrontDesk]);

  // Centre-scoped filtering
  const centreScopedReports = useMemo(() => {
    if (!selectedCentreId || selectedCentreId === 'all') {
      return reports;
    }
    return reports.filter((r) => r.centreId === selectedCentreId);
  }, [reports, selectedCentreId]);

  // Tab and search filtering
  const filteredReports = useMemo(() => {
    return centreScopedReports.filter((report) => {
      // Tab filter
      if (activeTab === 'my_drafts') {
        if (report.status !== 'draft' || report.createdBy !== currentUser.id) return false;
      } else if (activeTab === 'submitted') {
        if (report.status !== 'submitted') return false;
      } else if (activeTab === 'approved') {
        if (report.status !== 'approved') return false;
      } else if (activeTab === 'sent') {
        if (report.status !== 'sent') return false;
      } else if (activeTab === 'rejected') {
        if (report.status !== 'rejected') return false;
      } else if (activeTab === 'draft') {
        if (report.status !== 'draft') return false;
      }

      // Subject filter
      if (subjectFilter !== 'all' && report.subject.toLowerCase() !== subjectFilter.toLowerCase()) {
        return false;
      }

      // Type filter
      if (typeFilter !== 'all' && report.reportType.toLowerCase() !== typeFilter.toLowerCase()) {
        return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const fullName = `${report.childFirstName} ${report.childLastName}`.toLowerCase();
        const author = (report.authorName || '').toLowerCase();
        const subject = report.subject.toLowerCase();
        const centre = report.centreName.toLowerCase();
        if (
          !fullName.includes(query) &&
          !author.includes(query) &&
          !subject.includes(query) &&
          !centre.includes(query)
        ) {
          return false;
        }
      }

      return true;
    });
  }, [centreScopedReports, activeTab, subjectFilter, typeFilter, searchQuery, currentUser.id]);

  // Role-tailored KPI counts
  const kpiCounts = useMemo(() => {
    const list = centreScopedReports;
    if (isTutor) {
      return {
        drafts: list.filter((r) => r.status === 'draft' && r.createdBy === currentUser.id).length,
        rejected: list.filter((r) => r.status === 'rejected' && r.createdBy === currentUser.id).length,
        submitted: list.filter((r) => r.status === 'submitted' && r.createdBy === currentUser.id).length,
        completed: list.filter((r) => (r.status === 'approved' || r.status === 'sent') && r.createdBy === currentUser.id).length,
      };
    }
    if (isFrontDesk) {
      return {
        total: list.length,
        approved: list.filter((r) => r.status === 'approved').length,
        sent: list.filter((r) => r.status === 'sent').length,
      };
    }
    return {
      total: list.length,
      awaitingApproval: list.filter((r) => r.status === 'submitted').length,
      readyToSend: list.filter((r) => r.status === 'approved').length,
      sent: list.filter((r) => r.status === 'sent').length,
    };
  }, [centreScopedReports, isTutor, isFrontDesk, currentUser.id]);

  // Selection handlers for bulk actions
  const toggleSelectAll = () => {
    if (selectedIds.length === filteredReports.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredReports.map((r) => r.id));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  // Actions execution
  const handleWithdraw = (reportId: string) => {
    setActionError(null);
    startTransition(async () => {
      const res = await withdrawReportAction(reportId);
      if (res.success) {
        setReports((prev) =>
          prev.map((r) => (r.id === reportId ? { ...r, status: 'draft' } : r))
        );
        setActionSuccess('Report withdrawn to draft for editing.');
        router.refresh();
      } else {
        setActionError(res.error || 'Failed to withdraw report.');
      }
    });
  };

  const handleDeleteDraft = () => {
    if (!deleteModalReport) return;
    setActionError(null);
    startTransition(async () => {
      const res = await deleteReportAction(deleteModalReport.id);
      if (res.success) {
        setReports((prev) => prev.filter((r) => r.id !== deleteModalReport.id));
        setSelectedIds((prev) => prev.filter((id) => id !== deleteModalReport.id));
        setActionSuccess('Draft report deleted.');
        setDeleteModalReport(null);
        router.refresh();
      } else {
        setActionError(res.error || 'Failed to delete report.');
      }
    });
  };

  const handleApprove = () => {
    if (!approveModalReport) return;
    setActionError(null);
    startTransition(async () => {
      const res = await approveReportAction(approveModalReport.id, managerComments);
      if (res.success) {
        setReports((prev) =>
          prev.map((r) =>
            r.id === approveModalReport.id
              ? { ...r, status: 'approved', managerComments: managerComments || r.managerComments }
              : r
          )
        );
        setActionSuccess('Report approved successfully.');
        setApproveModalReport(null);
        setManagerComments('');
        router.refresh();
      } else {
        setActionError(res.error || 'Failed to approve report.');
      }
    });
  };

  const handleReject = () => {
    if (!rejectModalReport) return;
    if (!rejectionReason.trim()) {
      setActionError('Please provide a rejection reason for the tutor.');
      return;
    }
    setActionError(null);
    startTransition(async () => {
      const res = await rejectReportAction(rejectModalReport.id, rejectionReason.trim());
      if (res.success) {
        setReports((prev) =>
          prev.map((r) =>
            r.id === rejectModalReport.id
              ? { ...r, status: 'rejected', rejectionReason: rejectionReason.trim() }
              : r
          )
        );
        setActionSuccess('Report returned to tutor with revision feedback.');
        setRejectModalReport(null);
        setRejectionReason('');
        router.refresh();
      } else {
        setActionError(res.error || 'Failed to reject report.');
      }
    });
  };

  const handleSendToParent = (reportId: string) => {
    setActionError(null);
    startTransition(async () => {
      const res = await sendReportToParentAction(reportId);
      if (res.success) {
        setReports((prev) =>
          prev.map((r) => (r.id === reportId ? { ...r, status: 'sent' } : r))
        );
        setActionSuccess('Report officially sent and published to parent portal.');
        router.refresh();
      } else {
        setActionError(res.error || 'Failed to send report.');
      }
    });
  };

  const handleBulkApprove = () => {
    if (selectedIds.length === 0) return;
    setActionError(null);
    startTransition(async () => {
      const res = await bulkApproveReportsAction(selectedIds);
      if (res.success) {
        const approvedCount = res.results.filter((r) => r.success).length;
        setReports((prev) =>
          prev.map((r) => (selectedIds.includes(r.id) ? { ...r, status: 'approved' } : r))
        );
        setActionSuccess(`${approvedCount} report(s) approved successfully.`);
        setSelectedIds([]);
        router.refresh();
      } else {
        setActionError(res.error || 'Bulk approve failed.');
      }
    });
  };

  const handleBulkSend = () => {
    if (selectedIds.length === 0) return;
    setActionError(null);
    startTransition(async () => {
      const res = await bulkSendReportsAction(selectedIds);
      if (res.success) {
        const sentCount = res.results.filter((r) => r.success).length;
        setReports((prev) =>
          prev.map((r) => (selectedIds.includes(r.id) ? { ...r, status: 'sent' } : r))
        );
        setActionSuccess(`${sentCount} report(s) dispatched and published to parent portal.`);
        setSelectedIds([]);
        router.refresh();
      } else {
        setActionError(res.error || 'Bulk send failed.');
      }
    });
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-text">
            Assessment Reports
          </h1>
          <p className="text-sm text-text-muted mt-1">
            {isTutor
              ? 'Author, review, and submit termly academic progress reports for your students.'
              : isFrontDesk
              ? 'Reception desk directory: access approved and sent reports with one-click official PDF print.'
              : 'Review queue, quality control, approvals, and parent dispatch for student assessments.'}
          </p>
        </div>

        {/* Primary CTA */}
        {!isFrontDesk && (
          <div className="flex items-center gap-3">
            <Link
              href="/dashboard/assessments/new"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-accent text-on-accent font-semibold text-sm hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent shadow-sm transition-all"
              aria-label="Write new assessment report"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>New Assessment Report</span>
            </Link>
          </div>
        )}
      </div>

      {/* Action Messages */}
      {actionSuccess && (
        <div
          role="status"
          className="p-4 rounded-xl bg-success-soft border border-success/30 text-success text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{actionSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-success hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss message"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-danger-soft border border-danger/30 text-danger text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-danger hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss alert"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {isTutor && (
          <>
            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>My Drafts</span>
                <FileText className="w-4 h-4 text-text-muted" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-text">{kpiCounts.drafts}</div>
              <p className="text-xs text-text-muted mt-1">In progress</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Needs Revision</span>
                <AlertTriangle className="w-4 h-4 text-danger" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-danger">{kpiCounts.rejected}</div>
              <p className="text-xs text-text-muted mt-1">Returned by manager</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>In Review</span>
                <Clock className="w-4 h-4 text-info" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-info">{kpiCounts.submitted}</div>
              <p className="text-xs text-text-muted mt-1">Awaiting manager sign-off</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Approved &amp; Sent</span>
                <CheckCircle2 className="w-4 h-4 text-success" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-success">{kpiCounts.completed}</div>
              <p className="text-xs text-text-muted mt-1">Delivered to parents</p>
            </div>
          </>
        )}

        {isManagerOrOwner && (
          <>
            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Total Reports</span>
                <FileSpreadsheet className="w-4 h-4 text-text-muted" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-text">{kpiCounts.total}</div>
              <p className="text-xs text-text-muted mt-1">Across accessible centres</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Awaiting Review</span>
                <Clock className="w-4 h-4 text-accent" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-accent">{kpiCounts.awaitingApproval}</div>
              <p className="text-xs text-text-muted mt-1">Needs quality sign-off</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Ready to Send</span>
                <CheckCircle2 className="w-4 h-4 text-success" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-success">{kpiCounts.readyToSend}</div>
              <p className="text-xs text-text-muted mt-1">Approved reports</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Published &amp; Sent</span>
                <Send className="w-4 h-4 text-info" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-info">{kpiCounts.sent}</div>
              <p className="text-xs text-text-muted mt-1">Delivered to parent portal</p>
            </div>
          </>
        )}

        {isFrontDesk && (
          <>
            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Accessible Reports</span>
                <FileCheck2 className="w-4 h-4 text-text-muted" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-text">{kpiCounts.total}</div>
              <p className="text-xs text-text-muted mt-1">Approved &amp; sent</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Approved</span>
                <CheckCircle2 className="w-4 h-4 text-success" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-success">{kpiCounts.approved}</div>
              <p className="text-xs text-text-muted mt-1">Ready for reception print</p>
            </div>

            <div className="p-4 rounded-xl bg-surface border border-border shadow-xs">
              <div className="flex items-center justify-between text-text-muted text-xs font-medium mb-1">
                <span>Sent to Portal</span>
                <Send className="w-4 h-4 text-accent" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold text-accent">{kpiCounts.sent}</div>
              <p className="text-xs text-text-muted mt-1">Live on parent portal</p>
            </div>
          </>
        )}
      </div>

      {/* Tabs & Filters Card */}
      <div className="bg-surface border border-border rounded-2xl shadow-xs overflow-hidden">
        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Report status views"
          className="flex items-center gap-1 p-2 border-b border-border bg-surface-elevated/50 overflow-x-auto scrollbar-none"
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                id={`tab-${tab.id}`}
                aria-selected={isActive}
                aria-controls="reports-panel"
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-xl text-sm font-semibold transition-all whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  isActive
                    ? 'bg-surface text-text shadow-xs border border-border'
                    : 'text-text-muted hover:text-text hover:bg-surface/50'
                }`}
              >
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Filter Controls Bar */}
        <div className="p-4 border-b border-border flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
          {/* Search Input */}
          <div className="relative flex-1 min-w-[240px]">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by student, tutor, or subject..."
              aria-label="Search reports"
              className="w-full pl-10 pr-4 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Subject Dropdown */}
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              aria-label="Filter by subject"
              className="px-3 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <option value="all">All Subjects</option>
              {SUBJECT_OPTIONS.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>

            {/* Report Type Dropdown */}
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by report type"
              className="px-3 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <option value="all">All Types</option>
              {REPORT_TYPE_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            {/* Clear Filters Button */}
            {(searchQuery || subjectFilter !== 'all' || typeFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSubjectFilter('all');
                  setTypeFilter('all');
                }}
                className="px-3 py-2 min-h-[44px] text-xs font-semibold text-text-muted hover:text-text transition-colors"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Bulk Action Bar (For Managers / Org Owners when items selected) */}
        {isManagerOrOwner && selectedIds.length > 0 && (
          <div className="p-3 bg-accent-soft/40 border-b border-accent/20 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="flex items-center gap-2 font-medium text-text">
              <Check className="w-4 h-4 text-accent" aria-hidden="true" />
              <span>{selectedIds.length} report(s) selected</span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="default"
                size="sm"
                onClick={handleBulkApprove}
                disabled={isPending}
                className="min-h-[44px]"
              >
                Bulk Approve ({selectedIds.length})
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={handleBulkSend}
                disabled={isPending}
                className="min-h-[44px]"
              >
                Bulk Send to Parents ({selectedIds.length})
              </Button>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="min-h-[44px] px-3 text-xs font-medium text-text-muted hover:text-text"
              >
                Deselect all
              </button>
            </div>
          </div>
        )}

        {/* Reports Table / List */}
        <div id="reports-panel" role="tabpanel" aria-labelledby={`tab-${activeTab}`} className="overflow-x-auto">
          {filteredReports.length === 0 ? (
            <div className="p-8 text-center">
              <EmptyState
                icon={<FileText className="w-10 h-10 text-text-muted" aria-hidden="true" />}
                title="No assessment reports found"
                description={
                  searchQuery || subjectFilter !== 'all' || typeFilter !== 'all'
                    ? 'No reports match your active search filters. Try adjusting your query or resetting filters.'
                    : activeTab === 'my_drafts'
                    ? 'You have no open drafts. Click "New Assessment Report" to begin authoring.'
                    : activeTab === 'submitted'
                    ? 'No reports are currently awaiting manager approval.'
                    : activeTab === 'rejected'
                    ? 'Great news! There are no reports requiring revision.'
                    : 'No assessment reports have been created yet for this centre.'
                }
                action={
                  !isFrontDesk ? (
                    <Link
                      href="/dashboard/assessments/new"
                      className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl bg-accent text-on-accent font-semibold text-sm hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <Plus className="w-4 h-4" aria-hidden="true" />
                      <span>Write First Report</span>
                    </Link>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border bg-surface-elevated/30 text-xs font-semibold text-text-muted uppercase tracking-wider">
                  {isManagerOrOwner && (
                    <th className="py-3.5 pl-4 pr-2 w-10">
                      <input
                        type="checkbox"
                        checked={selectedIds.length === filteredReports.length && filteredReports.length > 0}
                        onChange={toggleSelectAll}
                        aria-label="Select all filtered reports"
                        className="rounded-sm border-border text-accent focus:ring-accent min-h-[20px] min-w-[20px]"
                      />
                    </th>
                  )}
                  <th className="py-3.5 px-4">Student &amp; Centre</th>
                  <th className="py-3.5 px-4">Subject &amp; Type</th>
                  <th className="py-3.5 px-4">Performance</th>
                  <th className="py-3.5 px-4">Author / Tutor</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right pr-6">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-sm">
                {filteredReports.map((report) => {
                  const isSelected = selectedIds.includes(report.id);
                  const isAuthor = report.createdBy === currentUser.id;

                  return (
                    <tr
                      key={report.id}
                      className={`hover:bg-surface-elevated/40 transition-colors ${
                        isSelected ? 'bg-accent-soft/20' : ''
                      }`}
                    >
                      {/* Checkbox */}
                      {isManagerOrOwner && (
                        <td className="py-3.5 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectOne(report.id)}
                            aria-label={`Select report for ${report.childFirstName} ${report.childLastName}`}
                            className="rounded-sm border-border text-accent focus:ring-accent min-h-[20px] min-w-[20px]"
                          />
                        </td>
                      )}

                      {/* Student & Centre */}
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-text flex items-center gap-1.5">
                          <span>{report.childFirstName} {report.childLastName}</span>
                          <span className="text-xs font-normal text-text-muted">({report.childSchoolYear})</span>
                        </div>
                        <div className="text-xs text-text-muted flex items-center gap-1 mt-0.5">
                          <School className="w-3 h-3" aria-hidden="true" />
                          <span>{report.centreName}</span>
                        </div>
                      </td>

                      {/* Subject & Type */}
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-text">{report.subject}</div>
                        <div className="text-xs text-text-muted">
                          {report.reportType} · {report.assessmentDate}
                        </div>
                      </td>

                      {/* Performance */}
                      <td className="py-3.5 px-4">
                        <div className="flex flex-col gap-1 items-start">
                          {getWorkingLevelBadge(report.workingLevel)}
                          {report.assessmentScore != null && (
                            <span className="text-xs text-text-secondary font-medium">
                              Score: {report.assessmentScore}%
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Author */}
                      <td className="py-3.5 px-4 text-text-secondary text-xs">
                        <div className="flex items-center gap-1 font-medium text-text">
                          <User className="w-3 h-3 text-text-muted" aria-hidden="true" />
                          <span>{report.authorName || 'Tutor'}</span>
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4">
                        <div className="space-y-1">
                          {getStatusBadge(report.status)}
                          {report.status === 'rejected' && report.rejectionReason && (
                            <div className="text-xs text-danger line-clamp-1 max-w-[200px]" title={report.rejectionReason}>
                              Reason: {report.rejectionReason}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right pr-6">
                        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                          {/* Tutor Actions */}
                          {isTutor && (
                            <>
                              {report.status === 'draft' && isAuthor && (
                                <>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-accent text-on-accent text-xs font-semibold hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                  >
                                    Resume Draft
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteModalReport(report)}
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-danger hover:bg-danger-soft text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger inline-flex items-center gap-1"
                                    aria-label="Delete draft"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                </>
                              )}

                              {report.status === 'rejected' && isAuthor && (
                                <>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-danger text-on-accent text-xs font-semibold hover:bg-danger/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger inline-flex items-center gap-1"
                                  >
                                    Revise &amp; Resubmit
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteModalReport(report)}
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-danger hover:bg-danger-soft text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger inline-flex items-center gap-1"
                                    aria-label="Delete draft"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                </>
                              )}

                              {report.status === 'submitted' && isAuthor && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleWithdraw(report.id)}
                                    disabled={isPending}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-surface border border-border text-text hover:bg-surface-elevated text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                  >
                                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                                    Withdraw to Draft
                                  </button>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-text-muted hover:text-text text-xs font-medium focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center"
                                  >
                                    <Eye className="w-4 h-4" aria-hidden="true" />
                                  </Link>
                                </>
                              )}

                              {(report.status === 'approved' || report.status === 'sent') && (
                                <>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-surface border border-border text-text hover:bg-surface-elevated text-xs font-semibold focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                  >
                                    View
                                  </Link>
                                  <a
                                    href={`/api/assessment-reports/${report.id}/pdf`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-accent hover:bg-accent-soft text-xs font-medium focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                    title="Download PDF"
                                  >
                                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>PDF</span>
                                  </a>
                                </>
                              )}
                            </>
                          )}

                          {/* Manager & Org Owner Actions */}
                          {isManagerOrOwner && (
                            <>
                              {report.status === 'submitted' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setApproveModalReport(report)}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-success text-on-accent text-xs font-semibold hover:bg-success/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-success inline-flex items-center gap-1"
                                  >
                                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRejectModalReport(report);
                                      setRejectionReason('');
                                    }}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-danger-soft text-danger border border-danger/30 text-xs font-semibold hover:bg-danger-soft/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger inline-flex items-center gap-1"
                                  >
                                    Reject
                                  </button>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-text-muted hover:text-text text-xs font-medium focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center"
                                    title="Inspect Report"
                                  >
                                    <Eye className="w-4 h-4" aria-hidden="true" />
                                  </Link>
                                </>
                              )}

                              {report.status === 'approved' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleSendToParent(report.id)}
                                    disabled={isPending}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-accent text-on-accent text-xs font-semibold hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                  >
                                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                                    Send to Parent
                                  </button>
                                  <a
                                    href={`/api/assessment-reports/${report.id}/pdf`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-accent hover:bg-accent-soft text-xs font-medium focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                    title="Download PDF"
                                  >
                                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                  </a>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-text-muted hover:text-text text-xs font-medium focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center"
                                    title="Inspect Report"
                                  >
                                    <Eye className="w-4 h-4" aria-hidden="true" />
                                  </Link>
                                </>
                              )}

                              {report.status === 'sent' && (
                                <>
                                  <Link
                                    href={`/dashboard/assessments/${report.id}`}
                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-surface border border-border text-text hover:bg-surface-elevated text-xs font-semibold focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                  >
                                    View
                                  </Link>
                                  <a
                                    href={`/api/assessment-reports/${report.id}/pdf`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[44px] px-2.5 py-1.5 rounded-lg text-accent hover:bg-accent-soft text-xs font-medium focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                    title="Download PDF"
                                  >
                                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>PDF</span>
                                  </a>
                                </>
                              )}

                              {(report.status === 'draft' || report.status === 'rejected') && (
                                <Link
                                  href={`/dashboard/assessments/${report.id}`}
                                  className="min-h-[44px] px-3 py-1.5 rounded-lg bg-surface border border-border text-text hover:bg-surface-elevated text-xs font-semibold focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                                >
                                  View / Edit
                                </Link>
                              )}
                            </>
                          )}

                          {/* Front Desk Actions */}
                          {isFrontDesk && (
                            <>
                              <Link
                                href={`/dashboard/assessments/${report.id}`}
                                className="min-h-[44px] px-3 py-1.5 rounded-lg bg-surface border border-border text-text hover:bg-surface-elevated text-xs font-semibold focus-visible:outline-2 focus-visible:outline-accent inline-flex items-center gap-1"
                              >
                                View
                              </Link>
                              <a
                                href={`/api/assessment-reports/${report.id}/pdf`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] px-3 py-1.5 rounded-lg bg-accent text-on-accent text-xs font-semibold hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent inline-flex items-center gap-1"
                              >
                                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Print PDF</span>
                              </a>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Reject Modal */}
      {rejectModalReport && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reject-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
        >
          <div className="bg-surface rounded-2xl max-w-lg w-full p-6 border border-border shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="reject-modal-title" className="text-lg font-bold text-text flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-danger" aria-hidden="true" />
                Reject Assessment Report
              </h2>
              <button
                type="button"
                onClick={() => setRejectModalReport(null)}
                className="text-text-muted hover:text-text p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-text-secondary leading-relaxed">
              Provide clear feedback explaining why this report requires revision. This reason will be prominently displayed to{' '}
              <strong>{rejectModalReport.authorName || 'the tutor'}</strong> so they can revise and resubmit.
            </p>

            <div>
              <label htmlFor="rejection-reason" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Rejection Reason <span className="text-danger">*</span>
              </label>
              <textarea
                id="rejection-reason"
                rows={4}
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder="e.g. Please add specific areas for improvement regarding algebra and clarify the homework completion rating..."
                className="w-full p-3 rounded-xl bg-surface-elevated border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-danger"
                required
                autoFocus
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setRejectModalReport(null)}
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
      {approveModalReport && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="approve-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
        >
          <div className="bg-surface rounded-2xl max-w-lg w-full p-6 border border-border shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="approve-modal-title" className="text-lg font-bold text-text flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-success" aria-hidden="true" />
                Approve Assessment Report
              </h2>
              <button
                type="button"
                onClick={() => setApproveModalReport(null)}
                className="text-text-muted hover:text-text p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-text-secondary leading-relaxed">
              Approving report for <strong>{approveModalReport.childFirstName} {approveModalReport.childLastName}</strong> ({approveModalReport.subject} · {approveModalReport.reportType}).
            </p>

            <div>
              <label htmlFor="manager-comments" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Manager Comments (Optional)
              </label>
              <textarea
                id="manager-comments"
                rows={3}
                value={managerComments}
                onChange={(e) => setManagerComments(e.target.value)}
                placeholder="Optional manager remarks to be printed on the official PDF..."
                className="w-full p-3 rounded-xl bg-surface-elevated border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setApproveModalReport(null)}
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

      {/* Delete Draft Modal */}
      {deleteModalReport && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
        >
          <div className="bg-surface rounded-2xl max-w-md w-full p-6 border border-border shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="delete-modal-title" className="text-lg font-bold text-text flex items-center gap-2">
                <Trash2 className="w-5 h-5 text-danger" aria-hidden="true" />
                Delete Draft Report?
              </h2>
              <button
                type="button"
                onClick={() => setDeleteModalReport(null)}
                className="text-text-muted hover:text-text p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-text-secondary leading-relaxed">
              Are you sure you want to delete this draft report for{' '}
              <strong>{deleteModalReport.childFirstName} {deleteModalReport.childLastName}</strong>? This action cannot be undone.
            </p>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModalReport(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-text-secondary hover:text-text hover:bg-surface-elevated"
              >
                Cancel
              </button>
              <Button
                variant="default"
                onClick={handleDeleteDraft}
                disabled={isPending}
                className="min-h-[44px] bg-danger hover:bg-danger/90 text-on-accent font-semibold px-5"
              >
                {isPending ? 'Deleting...' : 'Delete Draft'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export { AssessmentReportsHub };
