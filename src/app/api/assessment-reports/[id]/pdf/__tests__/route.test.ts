import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  selectQueue: [] as any[][],
  staffSession: null as any,
  parentSession: null as any,
  accessibleCentres: vi.fn(),
  renderPdf: vi.fn(),
}));

vi.mock('@/lib/session', () => ({
  getApiSession: vi.fn(() => Promise.resolve(m.staffSession)),
}));

vi.mock('@/lib/parent-auth', () => ({
  getCurrentParent: vi.fn(() => Promise.resolve(m.parentSession)),
}));

vi.mock('@/lib/permissions', () => ({
  getUserAccessibleCentreIds: m.accessibleCentres,
}));

vi.mock('@/lib/pdf/assessment-report-pdf', () => ({
  renderAssessmentReportPdfBuffer: m.renderPdf.mockResolvedValue(Buffer.from('%PDF-1.4 sample content')),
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

const VALID_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const CENTRE_ID = '33333333-3333-4333-8333-333333333333';

describe('GET /api/assessment-reports/[id]/pdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.selectQueue.length = 0;
    m.staffSession = null;
    m.parentSession = null;
    m.accessibleCentres.mockResolvedValue([CENTRE_ID]);
  });

  it('returns 404 for non-uuid param without hitting database', async () => {
    const req = new NextRequest('http://localhost:3000/api/assessment-reports/not-a-uuid/pdf');
    const res = await GET(req, { params: Promise.resolve({ id: 'not-a-uuid' }) });
    expect(res.status).toBe(404);
  });

  it('redacts parentName for staff with TUTOR role (UK GDPR minimisation)', async () => {
    m.staffSession = {
      user: {
        id: 'tutor-1',
        role: 'TUTOR',
        organisationId: ORG_ID,
      },
    };

    m.selectQueue.push([
      {
        id: VALID_ID,
        organisationId: ORG_ID,
        centreId: CENTRE_ID,
        centreName: 'Sydenham Centre',
        centreEmail: 'sydenham@example.test',
        centrePhone: '02081234567',
        childId: 'child-1',
        childFirstName: 'Alice',
        childLastName: 'Smith',
        childSchoolYear: 'Year 4',
        createdBy: 'tutor-1',
        authorName: 'Jane Tutor',
        subject: 'Maths',
        reportType: 'Initial Assessment',
        assessmentDate: '2026-11-29',
        workingLevel: 'At Expected Standard',
        status: 'draft',
        parentFirstName: 'Secret',
        parentLastName: 'Parent',
      },
    ]);

    const req = new NextRequest(`http://localhost:3000/api/assessment-reports/${VALID_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(200);
    expect(m.renderPdf).toHaveBeenCalledOnce();
    const pdfDataArg = m.renderPdf.mock.calls[0][0];
    // parentName must be redacted to '—' for tutors
    expect(pdfDataArg.student.parentName).toBe('—');
  });

  it('keeps parentName for MANAGER role', async () => {
    m.staffSession = {
      user: {
        id: 'manager-1',
        role: 'MANAGER',
        organisationId: ORG_ID,
      },
    };

    m.selectQueue.push([
      {
        id: VALID_ID,
        organisationId: ORG_ID,
        centreId: CENTRE_ID,
        centreName: 'Sydenham Centre',
        centreEmail: 'sydenham@example.test',
        centrePhone: '02081234567',
        childId: 'child-1',
        childFirstName: 'Alice',
        childLastName: 'Smith',
        childSchoolYear: 'Year 4',
        createdBy: 'tutor-1',
        authorName: 'Jane Tutor',
        subject: 'Maths',
        reportType: 'Initial Assessment',
        assessmentDate: '2026-11-29',
        workingLevel: 'At Expected Standard',
        status: 'approved',
        parentFirstName: 'Bob',
        parentLastName: 'Smith',
      },
    ]);

    const req = new NextRequest(`http://localhost:3000/api/assessment-reports/${VALID_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(200);
    expect(m.renderPdf).toHaveBeenCalledOnce();
    const pdfDataArg = m.renderPdf.mock.calls[0][0];
    expect(pdfDataArg.student.parentName).toBe('Bob Smith');
  });

  it('rejects FRONT_DESK access to unapproved draft reports', async () => {
    m.staffSession = {
      user: {
        id: 'fd-1',
        role: 'FRONT_DESK',
        organisationId: ORG_ID,
      },
    };

    m.selectQueue.push([
      {
        id: VALID_ID,
        organisationId: ORG_ID,
        centreId: CENTRE_ID,
        centreName: 'Sydenham Centre',
        centreEmail: 'sydenham@example.test',
        centrePhone: '02081234567',
        childId: 'child-1',
        childFirstName: 'Alice',
        childLastName: 'Smith',
        childSchoolYear: 'Year 4',
        createdBy: 'tutor-1',
        authorName: 'Jane Tutor',
        subject: 'Maths',
        reportType: 'Initial Assessment',
        assessmentDate: '2026-11-29',
        workingLevel: 'At Expected Standard',
        status: 'draft',
      },
    ]);

    const req = new NextRequest(`http://localhost:3000/api/assessment-reports/${VALID_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(404);
  });
  it("denies Tutor B from downloading Tutor A unapproved report (403 Forbidden)", async () => {
    m.staffSession = {
      user: {
        id: "user-tutor-b",
        role: "TUTOR",
        organisationId: ORG_ID,
      },
    };

    m.selectQueue.push([
      {
        id: VALID_ID,
        organisationId: ORG_ID,
        centreId: CENTRE_ID,
        centreName: "Sydenham Centre",
        centreEmail: "sydenham@example.test",
        centrePhone: "02081234567",
        childId: "child-1",
        childFirstName: "Alice",
        childLastName: "Smith",
        childSchoolYear: "Year 4",
        createdBy: "user-tutor-a",
        authorName: "Tutor Alice",
        subject: "Maths",
        reportType: "Initial Assessment",
        assessmentDate: "2026-11-29",
        workingLevel: "At Expected Standard",
        status: "draft",
        parentFirstName: "Secret",
        parentLastName: "Parent",
      },
    ]);

    const req = new NextRequest(`http://localhost:3000/api/assessment-reports/${VALID_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(403);
    expect(m.renderPdf).not.toHaveBeenCalled();
  });

  it("allows Tutor B to download Tutor A approved report (with parentName redacted to —)", async () => {
    m.staffSession = {
      user: {
        id: "user-tutor-b",
        role: "TUTOR",
        organisationId: ORG_ID,
      },
    };

    m.selectQueue.push([
      {
        id: VALID_ID,
        organisationId: ORG_ID,
        centreId: CENTRE_ID,
        centreName: "Sydenham Centre",
        centreEmail: "sydenham@example.test",
        centrePhone: "02081234567",
        childId: "child-1",
        childFirstName: "Alice",
        childLastName: "Smith",
        childSchoolYear: "Year 4",
        createdBy: "user-tutor-a",
        authorName: "Tutor Alice",
        subject: "Maths",
        reportType: "Initial Assessment",
        assessmentDate: "2026-11-29",
        workingLevel: "At Expected Standard",
        status: "approved",
        parentFirstName: "Bob",
        parentLastName: "Smith",
      },
    ]);

    const req = new NextRequest(`http://localhost:3000/api/assessment-reports/${VALID_ID}/pdf`);
    const res = await GET(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(200);
    expect(m.renderPdf).toHaveBeenCalledOnce();
    const pdfDataArg = m.renderPdf.mock.calls[0][0];
    expect(pdfDataArg.student.parentName).toBe("—");
  });
});
