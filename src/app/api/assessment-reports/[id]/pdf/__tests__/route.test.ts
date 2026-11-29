import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  staffSession: vi.fn(),
  parentSession: vi.fn(),
  accessibleCentres: vi.fn(),
  selectQueue: [] as any[][],
  renderPdf: vi.fn(),
}));

vi.mock('@/lib/session', () => ({
  getApiSession: m.staffSession,
}));

vi.mock('@/lib/parent-auth', () => ({
  getCurrentParent: m.parentSession,
}));

vi.mock('@/lib/permissions', () => ({
  getUserAccessibleCentreIds: m.accessibleCentres,
}));

vi.mock('@/lib/pdf/assessment-report-pdf', () => ({
  renderAssessmentReportPdfBuffer: m.renderPdf.mockResolvedValue(Buffer.from('%PDF-1.4 mock pdf data')),
}));

function makeSelectChain(rows: any[]) {
  const node: any = {
    from: () => node,
    innerJoin: () => node,
    leftJoin: () => node,
    where: () => Promise.resolve(rows),
    limit: () => Promise.resolve(rows),
    then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
  };
  return node;
}

vi.mock('@/db', () => ({
  db: {
    select: () => {
      const rows = m.selectQueue.shift() ?? [];
      return makeSelectChain(rows);
    },
  },
}));

import { GET } from '../route';

const REPORT_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const CENTRE_A = '33333333-3333-4333-8333-333333333333';
const CHILD_1 = '44444444-4444-4444-8444-444444444444';
const PARENT_1 = '55555555-5555-4555-8555-555555555555';

const mockReport = {
  id: REPORT_ID,
  organisationId: ORG_ID,
  centreId: CENTRE_A,
  centreName: 'Sydenham Centre',
  centreEmail: 'sydenham@example.test',
  childId: CHILD_1,
  childFirstName: 'Alice',
  childLastName: 'Smith',
  childSchoolYear: 'Year 4',
  childParentId: PARENT_1,
  createdBy: 'tutor-1',
  authorName: 'Jane Tutor',
  subject: 'Maths',
  reportType: 'Termly',
  assessmentDate: '2026-11-20',
  assessmentScore: 85,
  workingLevel: 'Above Expected Standard',
  homeworkCompletion: 'Excellent',
  attendanceRating: '100%',
  behaviourEngagement: 'Engaged',
  topicsCovered: 'Fractions',
  strengths: 'Quick mental math',
  areasForImprovement: null,
  recommendations: null,
  tutorFeedback: null,
  additionalComments: null,
  managerComments: null,
  status: 'approved',
  approvedAt: new Date(),
  approvedBy: 'manager-1',
  parentFirstName: 'Bob',
  parentLastName: 'Smith',
};

beforeEach(() => {
  vi.clearAllMocks();
  m.selectQueue.length = 0;
  m.accessibleCentres.mockResolvedValue([CENTRE_A]);
  m.staffSession.mockResolvedValue(null);
  m.parentSession.mockResolvedValue(null);
});

describe('GET /api/assessment-reports/[id]/pdf', () => {
  it('returns 401 when neither staff nor parent session is present', async () => {
    const req = new NextRequest(`https://app.example.test/api/assessment-reports/${REPORT_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: REPORT_ID }) });
    expect(res.status).toBe(401);
  });

  it('allows staff member with centre access to stream PDF', async () => {
    m.staffSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', organisationId: ORG_ID },
    });
    // 1. Report select
    m.selectQueue.push([mockReport]);
    // 2. Approver select
    m.selectQueue.push([{ name: 'Manager Mary', email: 'mary@example.test' }]);

    const req = new NextRequest(`https://app.example.test/api/assessment-reports/${REPORT_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: REPORT_ID }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toContain('Assessment_Report_Alice_Smith_2026-11-20.pdf');
  });

  it('allows authenticated parent to download PDF for their child if approved or sent', async () => {
    m.parentSession.mockResolvedValue({
      id: PARENT_1,
      organisationId: ORG_ID,
      children: [{ id: CHILD_1 }],
    });
    // 1. Report select
    m.selectQueue.push([mockReport]);
    // 2. Approver select
    m.selectQueue.push([{ name: 'Manager Mary', email: 'mary@example.test' }]);

    const req = new NextRequest(`https://app.example.test/api/assessment-reports/${REPORT_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: REPORT_ID }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
  });

  it('returns 404 for parent when report belongs to another parent’s child', async () => {
    m.parentSession.mockResolvedValue({
      id: 'other-parent',
      organisationId: ORG_ID,
      children: [{ id: 'other-child' }],
    });
    m.selectQueue.push([mockReport]);

    const req = new NextRequest(`https://app.example.test/api/assessment-reports/${REPORT_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: REPORT_ID }) });

    expect(res.status).toBe(404);
  });

  it('blocks front desk from downloading draft reports', async () => {
    m.staffSession.mockResolvedValue({
      user: { id: 'fd-1', role: 'FRONT_DESK', organisationId: ORG_ID },
    });
    m.selectQueue.push([{ ...mockReport, status: 'draft' }]);

    const req = new NextRequest(`https://app.example.test/api/assessment-reports/${REPORT_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: REPORT_ID }) });

    expect(res.status).toBe(404);
  });
});
