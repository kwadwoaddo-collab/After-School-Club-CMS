// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AssessmentReportsHub, type AssessmentReportItem } from '../AssessmentReportsHub';
import { CentreFilterProvider } from '@/components/dashboard/CentreFilterContext';

// Mock next/navigation
const mockRouter = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  back: vi.fn(),
};

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/assessments',
}));

// Mock next/link
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.PropsWithChildren<{ href: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// Mock server actions
const mockActions = vi.hoisted(() => ({
  approveReportAction: vi.fn(),
  rejectReportAction: vi.fn(),
  withdrawReportAction: vi.fn(),
  deleteReportAction: vi.fn(),
  sendReportToParentAction: vi.fn(),
  bulkApproveReportsAction: vi.fn(),
  bulkSendReportsAction: vi.fn(),
}));

vi.mock('@/features/assessment-reports/actions', () => ({
  approveReportAction: mockActions.approveReportAction,
  rejectReportAction: mockActions.rejectReportAction,
  withdrawReportAction: mockActions.withdrawReportAction,
  deleteReportAction: mockActions.deleteReportAction,
  sendReportToParentAction: mockActions.sendReportToParentAction,
  bulkApproveReportsAction: mockActions.bulkApproveReportsAction,
  bulkSendReportsAction: mockActions.bulkSendReportsAction,
}));

const sampleCentres = [
  { id: 'centre-1', name: 'Ilford Centre' },
  { id: 'centre-2', name: 'Stratford Centre' },
];

const sampleReports: AssessmentReportItem[] = [
  {
    id: 'rep-draft-1',
    organisationId: 'org-1',
    centreId: 'centre-1',
    centreName: 'Ilford Centre',
    childId: 'child-1',
    childFirstName: 'Alice',
    childLastName: 'Smith',
    childSchoolYear: 'Year 5',
    createdBy: 'tutor-user-1',
    authorName: 'Mr. Tutor',
    subject: 'Mathematics',
    reportType: 'Termly',
    assessmentDate: '2026-11-20',
    assessmentScore: 82,
    workingLevel: 'Expected Standard',
    status: 'draft',
    createdAt: new Date('2026-11-20'),
    updatedAt: new Date('2026-11-20'),
    parentFirstName: 'John',
    parentLastName: 'Smith',
    parentEmail: 'john@example.com',
  },
  {
    id: 'rep-submitted-1',
    organisationId: 'org-1',
    centreId: 'centre-1',
    centreName: 'Ilford Centre',
    childId: 'child-2',
    childFirstName: 'Bob',
    childLastName: 'Jones',
    childSchoolYear: 'Year 4',
    createdBy: 'tutor-user-1',
    authorName: 'Mr. Tutor',
    subject: 'English',
    reportType: 'Half-Termly',
    assessmentDate: '2026-11-21',
    assessmentScore: 74,
    workingLevel: 'Working Towards',
    status: 'submitted',
    submittedAt: new Date('2026-11-21'),
    createdAt: new Date('2026-11-21'),
    updatedAt: new Date('2026-11-21'),
    parentFirstName: 'Mary',
    parentLastName: 'Jones',
    parentEmail: 'mary@example.com',
  },
  {
    id: 'rep-approved-1',
    organisationId: 'org-1',
    centreId: 'centre-1',
    centreName: 'Ilford Centre',
    childId: 'child-3',
    childFirstName: 'Charlie',
    childLastName: 'Brown',
    childSchoolYear: 'Year 6',
    createdBy: 'tutor-user-2',
    authorName: 'Ms. Lead',
    subject: 'Science',
    reportType: 'Initial Assessment',
    assessmentDate: '2026-11-22',
    assessmentScore: 95,
    workingLevel: 'Greater Depth',
    status: 'approved',
    submittedAt: new Date('2026-11-21'),
    approvedAt: new Date('2026-11-22'),
    createdAt: new Date('2026-11-21'),
    updatedAt: new Date('2026-11-22'),
    parentFirstName: 'Sally',
    parentLastName: 'Brown',
    parentEmail: 'sally@example.com',
  },
  {
    id: 'rep-sent-1',
    organisationId: 'org-1',
    centreId: 'centre-2',
    centreName: 'Stratford Centre',
    childId: 'child-4',
    childFirstName: 'Diana',
    childLastName: 'Prince',
    childSchoolYear: 'Year 5',
    createdBy: 'tutor-user-1',
    authorName: 'Mr. Tutor',
    subject: 'Verbal Reasoning',
    reportType: 'Mock Exam',
    assessmentDate: '2026-11-23',
    assessmentScore: 88,
    workingLevel: 'Greater Depth',
    status: 'sent',
    submittedAt: new Date('2026-11-22'),
    approvedAt: new Date('2026-11-23'),
    sentAt: new Date('2026-11-23'),
    createdAt: new Date('2026-11-22'),
    updatedAt: new Date('2026-11-23'),
    parentFirstName: 'Hippolyta',
    parentLastName: 'Prince',
    parentEmail: 'hippolyta@example.com',
  },
];

const renderHub = (
  role: 'TUTOR' | 'MANAGER' | 'ORG_OWNER' | 'FRONT_DESK' = 'TUTOR',
  userId: string = 'tutor-user-1',
  reports = sampleReports
) => {
  return render(
    <CentreFilterProvider centres={sampleCentres} defaultCentreId="all">
      <AssessmentReportsHub
        initialReports={reports}
        centres={sampleCentres}
        currentUser={{
          id: userId,
          name: 'Test User',
          email: 'test@example.com',
          role,
        }}
      />
    </CentreFilterProvider>
  );
};

describe('AssessmentReportsHub Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe('Tutor Role Experience', () => {
    it('displays "New Assessment Report" button linking to /dashboard/assessments/new', () => {
      renderHub('TUTOR');
      const newBtn = screen.getByRole('link', { name: /New Assessment Report/i });
      expect(newBtn).toBeTruthy();
      expect(newBtn.getAttribute('href')).toBe('/dashboard/assessments/new');
    });

    it('displays Tutor-specific tabs including "My Drafts"', () => {
      renderHub('TUTOR');
      expect(screen.getByRole('tab', { name: /My Drafts/i })).toBeTruthy();
      expect(screen.getByRole('tab', { name: /Awaiting Approval/i })).toBeTruthy();
    });

    it('shows Resume Draft link for drafts created by the tutor', () => {
      renderHub('TUTOR', 'tutor-user-1');
      // Click "My Drafts" tab
      fireEvent.click(screen.getByRole('tab', { name: /My Drafts/i }));
      const resumeLink = screen.getByRole('link', { name: /Resume Draft/i });
      expect(resumeLink).toBeTruthy();
      expect(resumeLink.getAttribute('href')).toBe('/dashboard/assessments/rep-draft-1?mode=edit');
    });

    it('does NOT display manager Approve or Reject buttons to a Tutor', () => {
      renderHub('TUTOR', 'tutor-user-1');
      // Go to Awaiting Approval tab
      fireEvent.click(screen.getByRole('tab', { name: /Awaiting Approval/i }));
      expect(screen.queryByRole('button', { name: /^Approve$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Reject$/i })).toBeNull();
    });

    it('does NOT display bulk action bar to a Tutor', () => {
      renderHub('TUTOR', 'tutor-user-1');
      expect(screen.queryByText(/report\(s\) selected/i)).toBeNull();
    });
  });

  describe('Manager & Org Owner Experience', () => {
    it('displays Approve and Reject buttons for reports awaiting approval', () => {
      renderHub('MANAGER', 'mgr-user-1');
      // Click Awaiting Approval tab
      fireEvent.click(screen.getByRole('tab', { name: /Awaiting Approval/i }));
      expect(screen.getByRole('button', { name: /^Approve$/i })).toBeTruthy();
      expect(screen.getByRole('button', { name: /^Reject$/i })).toBeTruthy();
    });

    it('calls approveReportAction when Manager clicks Approve and confirms in modal', async () => {
      mockActions.approveReportAction.mockResolvedValueOnce({ success: true });
      renderHub('MANAGER', 'mgr-user-1');
      fireEvent.click(screen.getByRole('tab', { name: /Awaiting Approval/i }));
      const approveBtn = screen.getByRole('button', { name: /^Approve$/i });
      fireEvent.click(approveBtn);

      // Modal appears
      expect(screen.getByText(/Approve Assessment Report/i)).toBeTruthy();
      const confirmApproveBtn = screen.getByRole('button', { name: /Confirm Approval/i });
      fireEvent.click(confirmApproveBtn);

      await waitFor(() => {
        expect(mockActions.approveReportAction).toHaveBeenCalledWith('rep-submitted-1', '');
      });
    });

    it('opens rejection modal when Manager clicks Reject and requires non-empty feedback', async () => {
      renderHub('MANAGER', 'mgr-user-1');
      fireEvent.click(screen.getByRole('tab', { name: /Awaiting Approval/i }));
      const rejectBtn = screen.getByRole('button', { name: /^Reject$/i });
      fireEvent.click(rejectBtn);

      // Rejection modal appears
      expect(screen.getByText(/Reject Assessment Report/i)).toBeTruthy();
      const confirmRejectBtn = screen.getByRole('button', { name: /Confirm Rejection/i });
      expect(confirmRejectBtn).toBeTruthy();

      // Confirm button is disabled when reason is empty
      expect((confirmRejectBtn as HTMLButtonElement).disabled).toBe(true);

      // Enter rejection reason
      const reasonInput = screen.getByLabelText(/Rejection Reason/i);
      fireEvent.change(reasonInput, { target: { value: 'Please elaborate on algebra progress.' } });

      expect((confirmRejectBtn as HTMLButtonElement).disabled).toBe(false);

      mockActions.rejectReportAction.mockResolvedValueOnce({ success: true });
      fireEvent.click(confirmRejectBtn);

      await waitFor(() => {
        expect(mockActions.rejectReportAction).toHaveBeenCalledWith(
          'rep-submitted-1',
          'Please elaborate on algebra progress.'
        );
      });
    });

    it('displays "Send to Parent" for approved reports', async () => {
      mockActions.sendReportToParentAction.mockResolvedValueOnce({ success: true });
      renderHub('ORG_OWNER', 'owner-user-1');
      fireEvent.click(screen.getByRole('tab', { name: /Approved/i }));

      const sendBtn = screen.getByRole('button', { name: /Send to Parent/i });
      expect(sendBtn).toBeTruthy();

      fireEvent.click(sendBtn);
      await waitFor(() => {
        expect(mockActions.sendReportToParentAction).toHaveBeenCalledWith('rep-approved-1');
      });
    });

    it('allows selecting multiple reports and running bulk approve', async () => {
      mockActions.bulkApproveReportsAction.mockResolvedValueOnce({
        success: true,
        results: [{ id: 'rep-submitted-1', success: true }],
      });
      renderHub('MANAGER', 'mgr-user-1');
      fireEvent.click(screen.getByRole('tab', { name: /Awaiting Approval/i }));

      // Select individual checkbox
      const checkboxes = screen.getAllByRole('checkbox');
      fireEvent.click(checkboxes[1]); // select first row item

      // Bulk action banner appears
      expect(screen.getByText(/1 report\(s\) selected/i)).toBeTruthy();
      const bulkApproveBtn = screen.getByRole('button', { name: /Bulk Approve \(1\)/i });
      fireEvent.click(bulkApproveBtn);

      await waitFor(() => {
        expect(mockActions.bulkApproveReportsAction).toHaveBeenCalledWith(['rep-submitted-1']);
      });
    });
  });

  describe('Front Desk Experience', () => {
    it('does NOT display "New Assessment Report" button', () => {
      renderHub('FRONT_DESK', 'fd-user-1');
      expect(screen.queryByRole('link', { name: /New Assessment Report/i })).toBeNull();
    });

    it('does NOT display Approve, Reject, or Send buttons', () => {
      renderHub('FRONT_DESK', 'fd-user-1');
      expect(screen.queryByRole('button', { name: /^Approve$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Reject$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /Send to Parent/i })).toBeNull();
    });

    it('provides Download PDF link for approved and sent reports', () => {
      renderHub('FRONT_DESK', 'fd-user-1');
      fireEvent.click(screen.getByRole('tab', { name: /Approved/i }));

      const pdfLink = screen.getByRole('link', { name: /PDF/i });
      expect(pdfLink).toBeTruthy();
      expect(pdfLink.getAttribute('href')).toBe('/api/assessment-reports/rep-approved-1/pdf');
    });
  });

  describe('Filtering and Search', () => {
    it('filters reports dynamically when typing in search input', () => {
      renderHub('MANAGER', 'mgr-user-1');
      expect(screen.getByText('Alice Smith')).toBeTruthy();
      expect(screen.getByText('Bob Jones')).toBeTruthy();

      const searchInput = screen.getByLabelText(/Search reports/i);
      fireEvent.change(searchInput, { target: { value: 'Alice' } });

      expect(screen.getByText('Alice Smith')).toBeTruthy();
      expect(screen.queryByText('Bob Jones')).toBeNull();
    });

    it('filters reports by subject selector', () => {
      renderHub('MANAGER', 'mgr-user-1');
      const subjectSelect = screen.getByLabelText(/Filter by subject/i);
      fireEvent.change(subjectSelect, { target: { value: 'Mathematics' } });

      expect(screen.getByText('Alice Smith')).toBeTruthy();
      expect(screen.queryByText('Bob Jones')).toBeNull();
    });
  });
});
