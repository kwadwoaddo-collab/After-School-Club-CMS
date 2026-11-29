// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AssessmentReportWizard, type EnrolledStudentDTO } from '../AssessmentReportWizard';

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
  usePathname: () => '/dashboard/assessments/new',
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
  createOrResumeReportAction: vi.fn(),
  updateReportAction: vi.fn(),
  submitReportAction: vi.fn(),
  approveReportAction: vi.fn(),
}));

vi.mock('@/features/assessment-reports/actions', () => ({
  createOrResumeReportAction: mockActions.createOrResumeReportAction,
  updateReportAction: mockActions.updateReportAction,
  submitReportAction: mockActions.submitReportAction,
  approveReportAction: mockActions.approveReportAction,
}));

const sampleCentres = [
  { id: 'centre-1', name: 'Ilford Centre' },
];

const sampleStudents: EnrolledStudentDTO[] = [
  {
    id: 'child-1',
    firstName: 'Alice',
    lastName: 'Smith',
    schoolYear: 'Year 5',
    centreId: 'centre-1',
    centreName: 'Ilford Centre',
    subjects: ['Mathematics', 'English'],
  },
  {
    id: 'child-2',
    firstName: 'Bob',
    lastName: 'Jones',
    schoolYear: 'Year 4',
    centreId: 'centre-1',
    centreName: 'Ilford Centre',
    subjects: ['Science'],
  },
];

const renderWizard = (
  role: 'TUTOR' | 'MANAGER' | 'ORG_OWNER' | 'FRONT_DESK' = 'TUTOR',
  initialReport = null
) => {
  return render(
    <AssessmentReportWizard
      centres={sampleCentres}
      enrolledStudents={sampleStudents}
      currentUser={{
        id: 'user-tutor-1',
        name: 'John Tutor',
        email: 'tutor@example.com',
        role,
      }}
      initialReport={initialReport}
    />
  );
};

describe('AssessmentReportWizard Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  describe('Step 1: Student & Assessment Details', () => {
    it('renders Step 1 form elements and student list', () => {
      renderWizard();
      expect(screen.getByText(/Step 1 — Student & Assessment Details/i)).toBeTruthy();
      expect(screen.getByText('Alice Smith')).toBeTruthy();
      expect(screen.getByText('Bob Jones')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Next Step/i })).toBeTruthy();
    });

    it('shows error if Next Step is clicked without student selection', async () => {
      renderWizard();
      const nextBtn = screen.getByRole('button', { name: /Next Step/i });
      fireEvent.click(nextBtn);

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeTruthy();
        expect(screen.getByText(/Please select an enrolled student/i)).toBeTruthy();
      });
      // Stays on Step 1
      expect(screen.getByText(/Step 1 — Student & Assessment Details/i)).toBeTruthy();
    });

    it('selects a student and advances to Step 2 when Next Step is clicked', async () => {
      mockActions.createOrResumeReportAction.mockResolvedValueOnce({
        success: true,
        data: { id: 'rep-created-123' },
        resumed: false,
      });

      renderWizard();
      // Select Alice Smith
      const studentRadio = screen.getByRole('radio', { name: /Alice Smith/i });
      fireEvent.click(studentRadio);

      const nextBtn = screen.getByRole('button', { name: /Next Step/i });
      fireEvent.click(nextBtn);

      await waitFor(() => {
        expect(mockActions.createOrResumeReportAction).toHaveBeenCalled();
        expect(screen.getByText(/Step 2 — Scores, Working Level & Engagement/i)).toBeTruthy();
      });
    });
  });

  describe('Full 4-Step Wizard Flow', () => {
    it('walks through all 4 steps and submits report for approval', async () => {
      mockActions.createOrResumeReportAction.mockResolvedValueOnce({
        success: true,
        data: { id: 'rep-created-123' },
        resumed: false,
      });
      mockActions.updateReportAction.mockResolvedValue({
        success: true,
      });
      mockActions.submitReportAction.mockResolvedValueOnce({
        success: true,
      });

      renderWizard();

      // Step 1: Select student & proceed
      fireEvent.click(screen.getByRole('radio', { name: /Alice Smith/i }));
      fireEvent.click(screen.getByRole('button', { name: /Next Step/i }));

      await waitFor(() => {
        expect(screen.getByText(/Step 2 — Scores, Working Level & Engagement/i)).toBeTruthy();
      });

      // Step 2: Set working level & score
      const aboveExpectedRadio = screen.getByRole('radio', { name: /Above Expected Standard/i });
      fireEvent.click(aboveExpectedRadio);

      const scoreInput = screen.getByPlaceholderText('e.g. 85');
      fireEvent.change(scoreInput, { target: { value: '92' } });

      fireEvent.click(screen.getByRole('button', { name: /Next Step/i }));

      // Step 3: Enter narrative
      await waitFor(() => {
        expect(screen.getByText(/Step 3 — Structured Tutor Narrative/i)).toBeTruthy();
      });

      const strengthsInput = screen.getByLabelText(/Key Strengths/i);
      fireEvent.change(strengthsInput, { target: { value: 'Excellent problem solving and algebra mastery.' } });

      const areasInput = screen.getByLabelText(/Areas for Improvement/i);
      fireEvent.change(areasInput, { target: { value: 'Needs more practice with word problems under time constraints.' } });

      fireEvent.click(screen.getByRole('button', { name: /Next Step/i }));

      // Step 4: Review & Submit
      await waitFor(() => {
        expect(screen.getByText(/Step 4 — Review & Submit/i)).toBeTruthy();
      });

      // Verify preview displays entered information
      expect(screen.getByText('Alice Smith')).toBeTruthy();
      expect(screen.getByText(/Above Expected Standard/i)).toBeTruthy();
      expect(screen.getByText(/Excellent problem solving and algebra mastery/i)).toBeTruthy();

      // Submit for review
      const submitBtn = screen.getByRole('button', { name: /Submit for Manager Approval/i });
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(mockActions.submitReportAction).toHaveBeenCalledWith('rep-created-123');
        expect(mockRouter.push).toHaveBeenCalledWith('/dashboard/assessments/rep-created-123');
      });
    });

    it('allows navigating Back and preserves state across steps', async () => {
      mockActions.createOrResumeReportAction.mockResolvedValueOnce({
        success: true,
        data: { id: 'rep-created-123' },
        resumed: false,
      });

      renderWizard();

      // Select student and go to Step 2
      fireEvent.click(screen.getByRole('radio', { name: /Alice Smith/i }));
      fireEvent.click(screen.getByRole('button', { name: /Next Step/i }));

      await waitFor(() => {
        expect(screen.getByText(/Step 2 — Scores, Working Level & Engagement/i)).toBeTruthy();
      });

      // Click Back button
      const backBtn = screen.getByRole('button', { name: /Back/i });
      fireEvent.click(backBtn);

      // Returns to Step 1 and preserves selection
      expect(screen.getByText(/Step 1 — Student & Assessment Details/i)).toBeTruthy();
      const studentRadio = screen.getByRole('radio', { name: /Alice Smith/i });
      expect(studentRadio.getAttribute('aria-checked')).toBe('true');
    });
  });

  describe('Draft Saving', () => {
    it('allows saving draft at any step', async () => {
      mockActions.createOrResumeReportAction.mockResolvedValueOnce({
        success: true,
        data: { id: 'rep-draft-saved-1' },
      });

      renderWizard();

      // Select student
      fireEvent.click(screen.getByRole('radio', { name: /Alice Smith/i }));

      const saveDraftBtn = screen.getByRole('button', { name: /Save as Draft/i });
      expect((saveDraftBtn as HTMLButtonElement).disabled).toBe(false);

      fireEvent.click(saveDraftBtn);

      await waitFor(() => {
        expect(mockActions.createOrResumeReportAction).toHaveBeenCalled();
        expect(screen.getByText(/Draft report created and saved/i)).toBeTruthy();
      });
    });
  });
});
