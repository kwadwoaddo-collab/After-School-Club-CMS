'use client';

import React, { useState, useTransition, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  AlertCircle,
  Save,
  Send,
  User,
  School,
  GraduationCap,
  Sparkles,
  Sliders,
  AlertTriangle,
  RotateCcw
} from 'lucide-react';
import {
  createOrResumeReportAction,
  updateReportAction,
  submitReportAction,
  approveReportAction
} from '@/features/assessment-reports/actions';
import { type AssessmentReportItem, getWorkingLevelBadge } from './AssessmentReportsHub';
import { Button } from '@/components/ui/Button';

export interface EnrolledStudentDTO {
  id: string;
  firstName: string;
  lastName: string;
  schoolYear: string;
  centreId: string;
  centreName: string;
  subjects: string[];
}

interface AssessmentReportWizardProps {
  initialReport?: AssessmentReportItem | null;
  enrolledStudents: EnrolledStudentDTO[];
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

const WORKING_LEVEL_OPTIONS = [
  'Below Expected',
  'Working Towards Expected',
  'At Expected Standard',
  'Above Expected Standard',
  'Excellent',
];

const HOMEWORK_OPTIONS = ['Excellent', 'Good', 'Satisfactory', 'Needs Improvement'];
const ATTENDANCE_OPTIONS = ['Excellent', 'Good', 'Fair', 'Poor'];
const BEHAVIOUR_OPTIONS = ['Excellent', 'Good', 'Satisfactory', 'Needs Improvement'];

export default function AssessmentReportWizard({
  initialReport,
  enrolledStudents,
  currentUser,
  centres,
}: AssessmentReportWizardProps) {
  const router = useRouter();
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [isPending, startTransition] = useTransition();
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [resumedDraftNotice, setResumedDraftNotice] = useState<string | null>(null);

  // Active report ID if editing or saved
  const [reportId, setReportId] = useState<string | null>(initialReport?.id || null);

  // Step 1 State
  const [selectedChildId, setSelectedChildId] = useState<string>(initialReport?.childId || '');
  const [studentSearch, setStudentSearch] = useState<string>('');
  const [subject, setSubject] = useState<string>(initialReport?.subject || 'Mathematics');
  const [reportType, setReportType] = useState<string>(initialReport?.reportType || 'Termly');
  const [assessmentDate, setAssessmentDate] = useState<string>(
    initialReport?.assessmentDate || new Date().toISOString().split('T')[0]
  );

  // Step 2 State
  const [assessmentScore, setAssessmentScore] = useState<number | ''>(
    initialReport?.assessmentScore != null ? initialReport.assessmentScore : ''
  );
  const [workingLevel, setWorkingLevel] = useState<string>(
    initialReport?.workingLevel || 'At Expected Standard'
  );
  const [homeworkCompletion, setHomeworkCompletion] = useState<string>(
    initialReport?.homeworkCompletion || 'Good'
  );
  const [attendanceRating, setAttendanceRating] = useState<string>(
    initialReport?.attendanceRating || 'Good'
  );
  const [behaviourEngagement, setBehaviourEngagement] = useState<string>(
    initialReport?.behaviourEngagement || 'Good'
  );

  // Step 3 State
  const [topicsCovered, setTopicsCovered] = useState<string>(initialReport?.topicsCovered || '');
  const [strengths, setStrengths] = useState<string>(initialReport?.strengths || '');
  const [areasForImprovement, setAreasForImprovement] = useState<string>(
    initialReport?.areasForImprovement || ''
  );
  const [recommendations, setRecommendations] = useState<string>(
    initialReport?.recommendations || ''
  );
  const [tutorFeedback, setTutorFeedback] = useState<string>(initialReport?.tutorFeedback || '');
  const [additionalComments, setAdditionalComments] = useState<string>(
    initialReport?.additionalComments || ''
  );
  const [managerComments, setManagerComments] = useState<string>(
    initialReport?.managerComments || ''
  );

  const isManagerOrOwner = currentUser.role === 'MANAGER' || currentUser.role === 'ORG_OWNER';

  // Selected student object
  const selectedStudent = useMemo(() => {
    return enrolledStudents.find((s) => s.id === selectedChildId) || null;
  }, [enrolledStudents, selectedChildId]);

  // Filtered student list for picker
  const filteredStudents = useMemo(() => {
    if (!studentSearch.trim()) return enrolledStudents;
    const term = studentSearch.toLowerCase().trim();
    return enrolledStudents.filter(
      (s) =>
        s.firstName.toLowerCase().includes(term) ||
        s.lastName.toLowerCase().includes(term) ||
        s.schoolYear.toLowerCase().includes(term) ||
        s.centreName.toLowerCase().includes(term)
    );
  }, [enrolledStudents, studentSearch]);

  // Check / resume existing open draft when student, subject, and report type are chosen
  const handleSelectStudent = (student: EnrolledStudentDTO) => {
    setSelectedChildId(student.id);
    if (student.subjects && student.subjects.length > 0 && !initialReport) {
      setSubject(student.subjects[0]);
    }
  };

  // Build payload
  const buildPayload = (submitImmediately = false) => {
    return {
      childId: selectedChildId,
      subject,
      reportType,
      assessmentDate,
      workingLevel,
      assessmentScore: assessmentScore === '' ? null : Number(assessmentScore),
      homeworkCompletion: homeworkCompletion || null,
      attendanceRating: attendanceRating || null,
      behaviourEngagement: behaviourEngagement || null,
      topicsCovered: topicsCovered.trim() || null,
      strengths: strengths.trim() || null,
      areasForImprovement: areasForImprovement.trim() || null,
      recommendations: recommendations.trim() || null,
      tutorFeedback: tutorFeedback.trim() || null,
      additionalComments: additionalComments.trim() || null,
      managerComments: isManagerOrOwner ? managerComments.trim() || null : null,
      submitImmediately,
    };
  };

  // Save as Draft
  const handleSaveDraft = async () => {
    if (!selectedChildId) {
      setSaveError('Please select a student first.');
      setCurrentStep(1);
      return;
    }

    setSaveError(null);
    setSaveSuccess(null);

    startTransition(async () => {
      const payload = buildPayload(false);
      if (reportId) {
        const res = await updateReportAction(reportId, payload);
        if (res.success) {
          setSaveSuccess('Draft report saved successfully.');
        } else {
          setSaveError(res.error || 'Failed to update draft report.');
        }
      } else {
        const res = await createOrResumeReportAction(payload);
        if (res.success && res.data) {
          setReportId(res.data.id);
          if (res.resumed) {
            setResumedDraftNotice('An open draft already existed for this student & subject and has been resumed.');
          }
          setSaveSuccess('Draft report created and saved.');
        } else {
          setSaveError(res.error || 'Failed to save draft report.');
        }
      }
    });
  };

  // Step 1 Validation
  const validateStep1 = async (): Promise<boolean> => {
    if (!selectedChildId) {
      setSaveError('Please select an enrolled student.');
      return false;
    }
    if (!subject) {
      setSaveError('Please select a subject.');
      return false;
    }
    if (!reportType) {
      setSaveError('Please select a report type.');
      return false;
    }
    if (!assessmentDate) {
      setSaveError('Please choose an assessment date.');
      return false;
    }

    // Auto-create/resume draft when advancing from Step 1
    if (!reportId) {
      const payload = buildPayload(false);
      const res = await createOrResumeReportAction(payload);
      if (res.success && res.data) {
        setReportId(res.data.id);
        if (res.resumed) {
          setResumedDraftNotice('Existing open draft found and resumed for this student.');
          // Populate saved fields if available
          if (res.data.workingLevel) setWorkingLevel(res.data.workingLevel);
          if (res.data.assessmentScore != null) setAssessmentScore(res.data.assessmentScore);
          if (res.data.strengths) setStrengths(res.data.strengths);
          if (res.data.areasForImprovement) setAreasForImprovement(res.data.areasForImprovement);
          if (res.data.topicsCovered) setTopicsCovered(res.data.topicsCovered);
          if (res.data.recommendations) setRecommendations(res.data.recommendations);
          if (res.data.tutorFeedback) setTutorFeedback(res.data.tutorFeedback);
          if (res.data.additionalComments) setAdditionalComments(res.data.additionalComments);
        }
      }
    }
    setSaveError(null);
    return true;
  };

  // Step 2 Validation
  const validateStep2 = (): boolean => {
    if (assessmentScore !== '' && (Number(assessmentScore) < 0 || Number(assessmentScore) > 100)) {
      setSaveError('Assessment score must be between 0 and 100%.');
      return false;
    }
    if (!workingLevel) {
      setSaveError('Please specify the student’s working level.');
      return false;
    }
    setSaveError(null);
    return true;
  };

  // Step 3 Validation
  const validateStep3 = (): boolean => {
    if (!strengths.trim()) {
      setSaveError('Please write the student’s key strengths.');
      return false;
    }
    if (!areasForImprovement.trim()) {
      setSaveError('Please write the student’s areas for improvement.');
      return false;
    }
    setSaveError(null);
    return true;
  };

  const handleNext = async () => {
    if (currentStep === 1) {
      const ok = await validateStep1();
      if (!ok) return;
    } else if (currentStep === 2) {
      const ok = validateStep2();
      if (!ok) return;
    } else if (currentStep === 3) {
      const ok = validateStep3();
      if (!ok) return;
    }
    setCurrentStep((prev) => Math.min(prev + 1, 4));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrev = () => {
    setCurrentStep((prev) => Math.max(prev - 1, 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Step 4: Final Submit for Approval
  const handleSubmitForReview = () => {
    setSaveError(null);
    startTransition(async () => {
      const payload = buildPayload(false);
      let targetId = reportId;

      if (!targetId) {
        const createRes = await createOrResumeReportAction(payload);
        if (!createRes.success || !createRes.data) {
          setSaveError(createRes.error || 'Failed to create report.');
          return;
        }
        targetId = createRes.data.id;
      } else {
        const updateRes = await updateReportAction(targetId, payload);
        if (!updateRes.success) {
          setSaveError(updateRes.error || 'Failed to update report before submission.');
          return;
        }
      }

      const submitRes = await submitReportAction(targetId);
      if (submitRes.success) {
        router.push(`/dashboard/assessments/${targetId}`);
        router.refresh();
      } else {
        setSaveError(submitRes.error || 'Failed to submit report for approval.');
      }
    });
  };

  // Step 4: Direct Approve (Manager / Org Owner authoring)
  const handleDirectApprove = () => {
    setSaveError(null);
    startTransition(async () => {
      const payload = buildPayload(false);
      let targetId = reportId;

      if (!targetId) {
        const createRes = await createOrResumeReportAction(payload);
        if (!createRes.success || !createRes.data) {
          setSaveError(createRes.error || 'Failed to create report.');
          return;
        }
        targetId = createRes.data.id;
      } else {
        const updateRes = await updateReportAction(targetId, payload);
        if (!updateRes.success) {
          setSaveError(updateRes.error || 'Failed to update report before approval.');
          return;
        }
      }

      await submitReportAction(targetId);
      const approveRes = await approveReportAction(targetId, managerComments);
      if (approveRes.success) {
        router.push(`/dashboard/assessments/${targetId}`);
        router.refresh();
      } else {
        setSaveError(approveRes.error || 'Failed to approve report.');
      }
    });
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Top Navigation Bar */}
      <div className="flex items-center justify-between">
        <Link
          href="/dashboard/assessments"
          className="inline-flex items-center gap-2 min-h-[44px] text-sm font-semibold text-text-muted hover:text-text transition-colors focus-visible:outline-2 focus-visible:outline-accent"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to Assessments Hub</span>
        </Link>

        {/* Global Save Draft Button */}
        <Button
          type="button"
          variant="outline"
          onClick={handleSaveDraft}
          disabled={isPending || !selectedChildId}
          className="min-h-[44px] gap-2"
        >
          <Save className="w-4 h-4" aria-hidden="true" />
          <span>{isPending ? 'Saving...' : 'Save Draft'}</span>
        </Button>
      </div>

      {/* Title & Description */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-text">
          {initialReport ? 'Edit Assessment Report' : 'New Assessment Report'}
        </h1>
        <p className="text-sm text-text-muted mt-1">
          Complete the 4-step structured assessment to generate an official parent progress report.
        </p>
      </div>

      {/* Notifications */}
      {resumedDraftNotice && (
        <div
          role="status"
          className="p-4 rounded-xl bg-info-soft border border-info/30 text-info text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{resumedDraftNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setResumedDraftNotice(null)}
            className="text-info hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss notice"
          >
            ×
          </button>
        </div>
      )}

      {saveSuccess && (
        <div
          role="status"
          className="p-4 rounded-xl bg-success-soft border border-success/30 text-success text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{saveSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveSuccess(null)}
            className="text-success hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss message"
          >
            ×
          </button>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-danger-soft border border-danger/30 text-danger text-sm flex items-center justify-between"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{saveError}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            className="text-danger hover:opacity-80 p-1 min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
            aria-label="Dismiss alert"
          >
            ×
          </button>
        </div>
      )}

      {/* Rejection Notice Banner if Report was Rejected */}
      {initialReport?.status === 'rejected' && initialReport.rejectionReason && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-danger-soft border border-danger text-danger text-sm space-y-1"
        >
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            <span>Manager Revision Required</span>
          </div>
          <p className="leading-relaxed pl-6">
            <strong>Feedback from Manager:</strong> {initialReport.rejectionReason}
          </p>
        </div>
      )}

      {/* 4-Step Indicator */}
      <nav aria-label="Progress" className="bg-surface border border-border rounded-2xl p-4 shadow-xs">
        <ol className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4">
          {[
            { step: 1, name: 'Student Details', desc: 'Select pupil & subject' },
            { step: 2, name: 'Scores & Levels', desc: 'Working level & metrics' },
            { step: 3, name: 'Tutor Feedback', desc: 'Strengths & next steps' },
            { step: 4, name: 'Review & Submit', desc: 'Final preview' },
          ].map((item) => {
            const isCompleted = currentStep > item.step;
            const isCurrent = currentStep === item.step;

            return (
              <li
                key={item.step}
                className={`flex items-center gap-3 p-2 rounded-xl transition-colors ${
                  isCurrent ? 'bg-accent-soft/30 border border-accent/30' : ''
                }`}
                aria-current={isCurrent ? 'step' : undefined}
              >
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 transition-colors ${
                    isCompleted
                      ? 'bg-success text-on-accent'
                      : isCurrent
                      ? 'bg-accent text-on-accent ring-2 ring-accent/30 ring-offset-2 ring-offset-surface'
                      : 'bg-surface-elevated text-text-muted border border-border'
                  }`}
                >
                  {isCompleted ? <Check className="w-4 h-4" aria-hidden="true" /> : item.step}
                </div>
                <div className="min-w-0">
                  <div className={`text-xs font-bold truncate ${isCurrent ? 'text-accent' : 'text-text'}`}>
                    {item.name}
                  </div>
                  <div className="text-[11px] text-text-muted truncate hidden sm:block">
                    {item.desc}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Main Step Content Card */}
      <div className="bg-surface border border-border rounded-2xl p-6 shadow-xs space-y-6">
        {/* STEP 1: Student & Assessment Details */}
        {currentStep === 1 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg font-bold text-text">Step 1 — Student &amp; Assessment Details</h2>
              <p className="text-xs text-text-muted mt-0.5">
                Select an enrolled student at your centre, choose the assessment subject, and set the date.
              </p>
            </div>

            {/* Student Search & Picker */}
            <div className="space-y-3">
              <label htmlFor="student-search-input" className="block text-xs font-bold text-text-secondary uppercase">
                Enrolled Student <span className="text-danger">*</span>
              </label>

              {/* Search input for filtering enrolled students */}
              <input
                id="student-search-input"
                type="text"
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                placeholder="Type student name or centre to filter..."
                className="w-full px-4 py-2.5 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />

              {/* Student listbox */}
              <div
                role="radiogroup"
                aria-label="Enrolled students list"
                className="max-h-56 overflow-y-auto divide-y divide-border border border-border rounded-xl bg-surface-elevated/30"
              >
                {filteredStudents.length === 0 ? (
                  <div className="p-4 text-center text-xs text-text-muted">
                    No enrolled students found matching &quot;{studentSearch}&quot;.
                  </div>
                ) : (
                  filteredStudents.map((student) => {
                    const isSelected = selectedChildId === student.id;
                    return (
                      <button
                        key={student.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => handleSelectStudent(student)}
                        className={`w-full text-left p-3 flex items-center justify-between min-h-[44px] transition-colors hover:bg-surface-elevated/70 focus-visible:outline-2 focus-visible:outline-accent ${
                          isSelected ? 'bg-accent-soft/40 border-l-4 border-accent' : ''
                        }`}
                      >
                        <div>
                          <div className="font-bold text-sm text-text">
                            {student.firstName} {student.lastName}
                          </div>
                          <div className="text-xs text-text-muted flex items-center gap-2 mt-0.5">
                            <span>Year: {student.schoolYear}</span>
                            <span>•</span>
                            <span className="flex items-center gap-1">
                              <School className="w-3 h-3" aria-hidden="true" />
                              {student.centreName}
                            </span>
                          </div>
                        </div>
                        {isSelected && (
                          <span className="w-5 h-5 rounded-full bg-accent text-on-accent flex items-center justify-center">
                            <Check className="w-3 h-3" aria-hidden="true" />
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              {selectedStudent && (
                <div className="p-3 bg-surface-elevated rounded-xl border border-border flex items-center justify-between text-xs">
                  <div>
                    <span className="font-bold text-text">Selected Student:</span>{' '}
                    <span className="text-accent font-semibold">{selectedStudent.firstName} {selectedStudent.lastName}</span>{' '}
                    ({selectedStudent.schoolYear} · {selectedStudent.centreName})
                  </div>
                  {selectedStudent.subjects && selectedStudent.subjects.length > 0 && (
                    <div className="text-text-muted">
                      Enrolled: {selectedStudent.subjects.join(', ')}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Subject Selector */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="assessment-subject" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                  Subject <span className="text-danger">*</span>
                </label>
                <select
                  id="assessment-subject"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {SUBJECT_OPTIONS.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                </select>
              </div>

              {/* Report Type Selector */}
              <div>
                <label htmlFor="assessment-type" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                  Report Type <span className="text-danger">*</span>
                </label>
                <select
                  id="assessment-type"
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value)}
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {REPORT_TYPE_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Assessment Date */}
            <div>
              <label htmlFor="assessment-date" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Assessment Date <span className="text-danger">*</span>
              </label>
              <input
                id="assessment-date"
                type="date"
                value={assessmentDate}
                onChange={(e) => setAssessmentDate(e.target.value)}
                className="w-full sm:w-64 px-4 py-2.5 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                required
              />
            </div>
          </div>
        )}

        {/* STEP 2: Scores, Working Level & Engagement */}
        {currentStep === 2 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg font-bold text-text">Step 2 — Scores, Working Level &amp; Engagement</h2>
              <p className="text-xs text-text-muted mt-0.5">
                Evaluate student working standard, assessment score, attendance, and classroom engagement.
              </p>
            </div>

            {/* Working Level Selector */}
            <div>
              <label className="block text-xs font-bold text-text-secondary uppercase mb-2">
                Working Level <span className="text-danger">*</span>
              </label>
              <div role="radiogroup" aria-label="Working level" className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                {WORKING_LEVEL_OPTIONS.map((lvl) => {
                  const isSelected = workingLevel === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => setWorkingLevel(lvl)}
                      className={`p-3 min-h-[44px] rounded-xl border text-sm font-semibold text-left transition-all focus-visible:outline-2 focus-visible:outline-accent flex items-center justify-between ${
                        isSelected
                          ? 'border-accent bg-accent-soft/40 text-accent shadow-xs'
                          : 'border-border bg-surface hover:bg-surface-elevated text-text'
                      }`}
                    >
                      <span>{lvl}</span>
                      {isSelected && <Check className="w-4 h-4 text-accent" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Assessment Score Input & Slider */}
            <div className="p-4 bg-surface-elevated/40 border border-border rounded-xl space-y-3">
              <div className="flex items-center justify-between">
                <label htmlFor="assessment-score" className="text-xs font-bold text-text-secondary uppercase">
                  Assessment Score (% Optional)
                </label>
                <span className="text-xs font-semibold text-accent">
                  {assessmentScore !== '' ? `${assessmentScore}%` : 'Not scored'}
                </span>
              </div>
              <div className="flex items-center gap-4">
                <input
                  id="assessment-score"
                  type="number"
                  min="0"
                  max="100"
                  value={assessmentScore}
                  onChange={(e) => {
                    const val = e.target.value;
                    setAssessmentScore(val === '' ? '' : Math.min(100, Math.max(0, Number(val))));
                  }}
                  placeholder="e.g. 85"
                  className="w-28 px-3 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={assessmentScore === '' ? 50 : assessmentScore}
                  onChange={(e) => setAssessmentScore(Number(e.target.value))}
                  aria-label="Score slider"
                  className="flex-1 accent-accent min-h-[44px]"
                />
              </div>
            </div>

            {/* Engagement Metrics Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* Homework Completion */}
              <div>
                <label htmlFor="homework-completion" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                  Homework Completion
                </label>
                <select
                  id="homework-completion"
                  value={homeworkCompletion}
                  onChange={(e) => setHomeworkCompletion(e.target.value)}
                  className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {HOMEWORK_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              {/* Attendance Rating */}
              <div>
                <label htmlFor="attendance-rating" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                  Attendance Rating
                </label>
                <select
                  id="attendance-rating"
                  value={attendanceRating}
                  onChange={(e) => setAttendanceRating(e.target.value)}
                  className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {ATTENDANCE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              {/* Behaviour & Engagement */}
              <div>
                <label htmlFor="behaviour-engagement" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                  Behaviour &amp; Engagement
                </label>
                <select
                  id="behaviour-engagement"
                  value={behaviourEngagement}
                  onChange={(e) => setBehaviourEngagement(e.target.value)}
                  className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-surface border border-border text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {BEHAVIOUR_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {/* STEP 3: Structured Tutor Narrative */}
        {currentStep === 3 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg font-bold text-text">Step 3 — Structured Tutor Narrative</h2>
              <p className="text-xs text-text-muted mt-0.5">
                Provide constructive feedback, highlight accomplishments, and guide parents on next steps.
              </p>
            </div>

            {/* Key Strengths */}
            <div>
              <label htmlFor="report-strengths" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Key Strengths <span className="text-danger">*</span>
              </label>
              <textarea
                id="report-strengths"
                rows={3}
                value={strengths}
                onChange={(e) => setStrengths(e.target.value)}
                placeholder="What did the student excel in during this assessment period?"
                className="w-full p-3 rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                required
              />
              <p className="text-[11px] text-text-muted mt-1">Highlighted on the official report card PDF.</p>
            </div>

            {/* Areas for Improvement */}
            <div>
              <label htmlFor="report-areas" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Areas for Improvement <span className="text-danger">*</span>
              </label>
              <textarea
                id="report-areas"
                rows={3}
                value={areasForImprovement}
                onChange={(e) => setAreasForImprovement(e.target.value)}
                placeholder="What topics or competencies require further focus and practice?"
                className="w-full p-3 rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                required
              />
            </div>

            {/* Topics Covered */}
            <div>
              <label htmlFor="report-topics" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Topics Covered (Optional)
              </label>
              <textarea
                id="report-topics"
                rows={2}
                value={topicsCovered}
                onChange={(e) => setTopicsCovered(e.target.value)}
                placeholder="e.g. Fractions, Decimals, Long Division, Comprehension Techniques..."
                className="w-full p-3 rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </div>

            {/* Recommendations / Next Steps */}
            <div>
              <label htmlFor="report-recommendations" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Recommendations &amp; Next Steps
              </label>
              <textarea
                id="report-recommendations"
                rows={2}
                value={recommendations}
                onChange={(e) => setRecommendations(e.target.value)}
                placeholder="Specific guidance for the pupil and parent over the coming half-term..."
                className="w-full p-3 rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </div>

            {/* Tutor Feedback Summary */}
            <div>
              <label htmlFor="report-tutor-feedback" className="block text-xs font-bold text-text-secondary uppercase mb-1.5">
                Tutor Summary Comments
              </label>
              <textarea
                id="report-tutor-feedback"
                rows={3}
                value={tutorFeedback}
                onChange={(e) => setTutorFeedback(e.target.value)}
                placeholder="Overall summary of the student's progress and mindset in class..."
                className="w-full p-3 rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </div>

            {/* Manager Comments (Only editable for Manager / Owner) */}
            {isManagerOrOwner && (
              <div className="p-4 bg-accent-soft/20 border border-accent/20 rounded-xl space-y-2">
                <label htmlFor="report-manager-comments" className="block text-xs font-bold text-accent uppercase">
                  Manager Sign-Off Comments (Manager / Org Owner Only)
                </label>
                <textarea
                  id="report-manager-comments"
                  rows={2}
                  value={managerComments}
                  onChange={(e) => setManagerComments(e.target.value)}
                  placeholder="Optional manager feedback printed alongside tutor commentary..."
                  className="w-full p-3 rounded-xl bg-surface border border-border text-sm text-text placeholder:text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
              </div>
            )}
          </div>
        )}

        {/* STEP 4: Preview & Submit */}
        {currentStep === 4 && (
          <div className="space-y-6">
            <div>
              <h2 className="text-lg font-bold text-text">Step 4 — Review &amp; Submit</h2>
              <p className="text-xs text-text-muted mt-0.5">
                Carefully review the report preview below before submitting for manager approval.
              </p>
            </div>

            {/* Preview Card */}
            <div className="border border-border rounded-2xl p-6 bg-surface-elevated/40 space-y-6">
              {/* Header Strip */}
              <div className="border-b border-border pb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-accent uppercase tracking-wider">Official Assessment Report</span>
                  <h3 className="text-xl font-bold text-text">
                    {selectedStudent ? `${selectedStudent.firstName} ${selectedStudent.lastName}` : 'Student Name'}
                  </h3>
                  <div className="text-xs text-text-muted mt-0.5">
                    Year: {selectedStudent?.schoolYear || 'Year Group'} • Centre: {selectedStudent?.centreName || 'Centre'}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-semibold text-text">{subject}</div>
                  <div className="text-xs text-text-muted">{reportType} • {assessmentDate}</div>
                </div>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div className="p-3 rounded-xl bg-surface border border-border">
                  <div className="text-[11px] text-text-muted uppercase font-bold">Working Level</div>
                  <div className="mt-1">{getWorkingLevelBadge(workingLevel)}</div>
                </div>

                <div className="p-3 rounded-xl bg-surface border border-border">
                  <div className="text-[11px] text-text-muted uppercase font-bold">Score</div>
                  <div className="text-lg font-bold text-text mt-0.5">
                    {assessmentScore !== '' ? `${assessmentScore}%` : '—'}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-surface border border-border">
                  <div className="text-[11px] text-text-muted uppercase font-bold">Homework</div>
                  <div className="text-sm font-semibold text-text mt-1">{homeworkCompletion}</div>
                </div>

                <div className="p-3 rounded-xl bg-surface border border-border">
                  <div className="text-[11px] text-text-muted uppercase font-bold">Engagement</div>
                  <div className="text-sm font-semibold text-text mt-1">{behaviourEngagement}</div>
                </div>
              </div>

              {/* Narrative Sections */}
              <div className="space-y-4 text-sm divide-y divide-border">
                {topicsCovered && (
                  <div className="pt-2">
                    <span className="font-bold text-xs uppercase tracking-wider text-text-muted block mb-1">Topics Covered</span>
                    <p className="text-text leading-relaxed whitespace-pre-wrap">{topicsCovered}</p>
                  </div>
                )}

                <div className="pt-3">
                  <span className="font-bold text-xs uppercase tracking-wider text-success block mb-1">Key Strengths</span>
                  <p className="text-text leading-relaxed whitespace-pre-wrap">{strengths}</p>
                </div>

                <div className="pt-3">
                  <span className="font-bold text-xs uppercase tracking-wider text-warning block mb-1">Areas for Improvement</span>
                  <p className="text-text leading-relaxed whitespace-pre-wrap">{areasForImprovement}</p>
                </div>

                {recommendations && (
                  <div className="pt-3">
                    <span className="font-bold text-xs uppercase tracking-wider text-info block mb-1">Recommendations &amp; Next Steps</span>
                    <p className="text-text leading-relaxed whitespace-pre-wrap">{recommendations}</p>
                  </div>
                )}

                {tutorFeedback && (
                  <div className="pt-3">
                    <span className="font-bold text-xs uppercase tracking-wider text-text-muted block mb-1">Tutor Feedback</span>
                    <p className="text-text leading-relaxed whitespace-pre-wrap">{tutorFeedback}</p>
                  </div>
                )}

                {managerComments && (
                  <div className="pt-3">
                    <span className="font-bold text-xs uppercase tracking-wider text-accent block mb-1">Manager Feedback</span>
                    <p className="text-text leading-relaxed whitespace-pre-wrap">{managerComments}</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Wizard Footer Controls */}
        <div className="border-t border-border pt-4 flex flex-col sm:flex-row items-center justify-between gap-3">
          {/* Back button */}
          <div>
            {currentStep > 1 && (
              <Button
                type="button"
                variant="outline"
                onClick={handlePrev}
                disabled={isPending}
                className="min-h-[44px] gap-2"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Back</span>
              </Button>
            )}
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={handleSaveDraft}
              disabled={isPending || !selectedChildId}
              className="min-h-[44px] gap-2"
            >
              <Save className="w-4 h-4" aria-hidden="true" />
              <span>Save as Draft</span>
            </Button>

            {currentStep < 4 ? (
              <Button
                type="button"
                variant="default"
                onClick={handleNext}
                disabled={isPending}
                className="min-h-[44px] gap-2 bg-accent hover:bg-accent/90 text-on-accent"
              >
                <span>Next Step</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="default"
                  onClick={handleSubmitForReview}
                  disabled={isPending}
                  className="min-h-[44px] gap-2 bg-accent hover:bg-accent/90 text-on-accent font-semibold px-5"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>{isPending ? 'Submitting...' : 'Submit for Manager Approval'}</span>
                </Button>

                {isManagerOrOwner && (
                  <Button
                    type="button"
                    variant="default"
                    onClick={handleDirectApprove}
                    disabled={isPending}
                    className="min-h-[44px] gap-2 bg-success hover:bg-success/90 text-on-accent font-semibold px-5"
                  >
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span>{isPending ? 'Approving...' : 'Approve Report'}</span>
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export { AssessmentReportWizard };
