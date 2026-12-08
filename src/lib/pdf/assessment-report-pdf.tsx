import React from 'react';
import { Document, Page, Text, View, StyleSheet, renderToBuffer } from '@react-pdf/renderer';

export interface AssessmentReportPdfData {
  report: {
    id: string;
    subject: string;
    reportType: string;
    assessmentDate: string | Date;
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
    status: string;
    approvedAt?: string | Date | null;
  };
  student: {
    name: string;
    parentName?: string | null;
    yearGroup?: string | null;
    school?: string | null;
  };
  centre: {
    name: string;
    email?: string | null;
    phone?: string | null;
    website?: string | null;
    address?: string | null;
  };
  tutor: {
    name: string;
  };
  approver?: {
    name?: string | null;
  } | null;
}

const BRAND = {
  navy: '#0f172a',
  teal: '#14b8a6',
  light: '#f8fafc',
  muted: '#64748b',
  white: '#ffffff',
  text: '#1e293b',
  border: '#cbd5e1',
  lightBlue: '#f0f9ff',
  lightTeal: '#ccfbf1',
};

const styles = StyleSheet.create({
  page: {
    paddingTop: 0,
    paddingBottom: 28,
    paddingLeft: 24,
    paddingRight: 24,
    fontFamily: 'Helvetica',
    fontSize: 8.5,
    color: BRAND.text,
    lineHeight: 1.3,
    backgroundColor: BRAND.white,
  },
  headerNavy: {
    backgroundColor: BRAND.navy,
    paddingTop: 14,
    paddingBottom: 12,
    paddingLeft: 24,
    paddingRight: 24,
    marginLeft: -24,
    marginRight: -24,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerStrip: {
    height: 3,
    backgroundColor: BRAND.teal,
    marginLeft: -24,
    marginRight: -24,
    marginBottom: 12,
  },
  headerTitle: {
    color: BRAND.white,
    fontSize: 12,
    fontFamily: 'Helvetica-Bold',
  },
  headerSub: {
    color: '#94a3b8',
    fontSize: 7,
    marginTop: 2,
  },
  headerRight: {
    textAlign: 'right',
  },
  headerBadge: {
    color: BRAND.teal,
    fontSize: 9,
    fontFamily: 'Helvetica-Bold',
  },
  headerConfidential: {
    color: '#94a3b8',
    fontSize: 7,
    marginTop: 2,
  },
  // Grid Table
  gridTable: {
    borderWidth: 0.5,
    borderColor: BRAND.border,
    marginBottom: 10,
  },
  gridRow: {
    flexDirection: 'row',
    borderBottomWidth: 0.5,
    borderBottomColor: BRAND.border,
  },
  gridRowLast: {
    flexDirection: 'row',
  },
  gridCellLabel: {
    width: '22%',
    backgroundColor: BRAND.light,
    padding: 3.5,
    fontFamily: 'Helvetica-Bold',
    fontSize: 7.5,
    color: BRAND.muted,
    borderRightWidth: 0.5,
    borderRightColor: BRAND.border,
  },
  gridCellValue: {
    width: '28%',
    padding: 3.5,
    fontSize: 8,
    color: BRAND.text,
    borderRightWidth: 0.5,
    borderRightColor: BRAND.border,
  },
  gridCellValueLast: {
    width: '28%',
    padding: 3.5,
    fontSize: 8,
    color: BRAND.text,
  },
  // Feedback section
  sectionHeader: {
    fontSize: 8.5,
    fontFamily: 'Helvetica-Bold',
    color: BRAND.navy,
    marginTop: 4,
    marginBottom: 3,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  cardBox: {
    borderWidth: 0.5,
    borderColor: BRAND.border,
    borderRadius: 2,
    marginBottom: 8,
    backgroundColor: BRAND.white,
  },
  cardLabel: {
    backgroundColor: BRAND.light,
    paddingTop: 3,
    paddingBottom: 3,
    paddingLeft: 6,
    paddingRight: 6,
    fontSize: 7.5,
    fontFamily: 'Helvetica-Bold',
    color: BRAND.muted,
    borderBottomWidth: 0.5,
    borderBottomColor: BRAND.border,
  },
  cardContent: {
    padding: 6,
    fontSize: 8,
    color: BRAND.text,
    lineHeight: 1.35,
  },
  managerCard: {
    borderWidth: 0.5,
    borderColor: '#7dd3fc',
    borderRadius: 2,
    marginBottom: 8,
    backgroundColor: BRAND.lightBlue,
  },
  managerCardLabel: {
    backgroundColor: '#bae6fd',
    paddingTop: 3,
    paddingBottom: 3,
    paddingLeft: 6,
    paddingRight: 6,
    fontSize: 7.5,
    fontFamily: 'Helvetica-Bold',
    color: '#0369a1',
    borderBottomWidth: 0.5,
    borderBottomColor: '#7dd3fc',
  },
  // Auth Block
  authRow: {
    flexDirection: 'row',
    backgroundColor: BRAND.light,
    borderWidth: 0.5,
    borderColor: BRAND.border,
    padding: 5,
    marginTop: 4,
    marginBottom: 10,
    justifyContent: 'space-between',
  },
  authItem: {
    fontSize: 7.5,
    color: BRAND.muted,
  },
  authItemBold: {
    fontFamily: 'Helvetica-Bold',
    color: BRAND.text,
  },
  // Footer
  footerBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: BRAND.navy,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 24,
    paddingRight: 24,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  footerText: {
    color: '#94a3b8',
    fontSize: 6.5,
  },
});

function formatDate(val: string | Date | null | undefined): string {
  if (!val) return '—';
  try {
    const d = typeof val === 'string' ? new Date(val) : val;
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return String(val);
  }
}

export function AssessmentReportPdf({ data }: { data: AssessmentReportPdfData }) {
  const { report, student, centre, tutor, approver } = data;
  const scoreDisplay = report.assessmentScore != null ? `${report.assessmentScore}%` : '—';
  const approvedDateStr = report.approvedAt ? formatDate(report.approvedAt) : '—';

  return (
    <Document
      title={`Assessment Report – ${student.name} – ${formatDate(report.assessmentDate)}`}
      author={centre.name}
    >
      <Page size="A4" style={styles.page} wrap>
        {/* Header */}
        <View style={styles.headerNavy} fixed>
          <View>
            <Text style={styles.headerTitle}>{centre.name}</Text>
            <Text style={styles.headerSub}>
              {[centre.email, centre.phone, centre.website].filter(Boolean).join('  |  ')}
            </Text>
          </View>
          <View style={styles.headerRight}>
            <Text style={styles.headerBadge}>Student Assessment Report</Text>
            <Text style={styles.headerConfidential}>Confidential – Parent/Guardian use only</Text>
          </View>
        </View>
        <View style={styles.headerStrip} fixed />

        {/* 4-column Info Grid */}
        <View style={styles.gridTable}>
          <View style={styles.gridRow}>
            <Text style={styles.gridCellLabel}>Student Name</Text>
            <Text style={styles.gridCellValue}>{student.name || '—'}</Text>
            <Text style={styles.gridCellLabel}>Assessment Date</Text>
            <Text style={styles.gridCellValueLast}>{formatDate(report.assessmentDate)}</Text>
          </View>
          <View style={styles.gridRow}>
            <Text style={styles.gridCellLabel}>Parent / Guardian</Text>
            <Text style={styles.gridCellValue}>{student.parentName || '—'}</Text>
            <Text style={styles.gridCellLabel}>Subject</Text>
            <Text style={styles.gridCellValueLast}>{report.subject || '—'}</Text>
          </View>
          <View style={styles.gridRow}>
            <Text style={styles.gridCellLabel}>Year Group</Text>
            <Text style={styles.gridCellValue}>{student.yearGroup || '—'}</Text>
            <Text style={styles.gridCellLabel}>Assessment Type</Text>
            <Text style={styles.gridCellValueLast}>{report.reportType || '—'}</Text>
          </View>
          <View style={styles.gridRow}>
            <Text style={styles.gridCellLabel}>School</Text>
            <Text style={styles.gridCellValue}>{student.school || '—'}</Text>
            <Text style={styles.gridCellLabel}>Tutor</Text>
            <Text style={styles.gridCellValueLast}>{tutor.name || '—'}</Text>
          </View>
          <View style={styles.gridRow}>
            <Text style={styles.gridCellLabel}>Working Level</Text>
            <Text style={styles.gridCellValue}>{report.workingLevel || '—'}</Text>
            <Text style={styles.gridCellLabel}>Score</Text>
            <Text style={styles.gridCellValueLast}>{scoreDisplay}</Text>
          </View>
          <View style={styles.gridRow}>
            <Text style={styles.gridCellLabel}>Homework</Text>
            <Text style={styles.gridCellValue}>{report.homeworkCompletion || '—'}</Text>
            <Text style={styles.gridCellLabel}>Attendance</Text>
            <Text style={styles.gridCellValueLast}>{report.attendanceRating || '—'}</Text>
          </View>
          <View style={styles.gridRowLast}>
            <Text style={styles.gridCellLabel}>Behaviour</Text>
            <Text style={styles.gridCellValue}>{report.behaviourEngagement || '—'}</Text>
            <Text style={styles.gridCellLabel}>Status</Text>
            <Text style={styles.gridCellValueLast}>{report.status.toUpperCase()}</Text>
          </View>
        </View>

        {/* Narrative sections */}
        {report.strengths ? (
          <View style={styles.cardBox} wrap={false}>
            <Text style={styles.cardLabel}>STRENGTHS & HIGHLIGHTS</Text>
            <Text style={styles.cardContent}>{report.strengths}</Text>
          </View>
        ) : null}

        {report.areasForImprovement ? (
          <View style={styles.cardBox} wrap={false}>
            <Text style={styles.cardLabel}>AREAS FOR IMPROVEMENT</Text>
            <Text style={styles.cardContent}>{report.areasForImprovement}</Text>
          </View>
        ) : null}

        {report.topicsCovered ? (
          <View style={styles.cardBox} wrap={false}>
            <Text style={styles.cardLabel}>TOPICS COVERED</Text>
            <Text style={styles.cardContent}>{report.topicsCovered}</Text>
          </View>
        ) : null}

        {report.recommendations ? (
          <View style={styles.cardBox} wrap={false}>
            <Text style={styles.cardLabel}>NEXT STEPS & RECOMMENDATIONS</Text>
            <Text style={styles.cardContent}>{report.recommendations}</Text>
          </View>
        ) : null}

        {report.tutorFeedback || report.additionalComments ? (
          <View style={styles.cardBox} wrap={false}>
            <Text style={styles.cardLabel}>TUTOR FEEDBACK & ADDITIONAL COMMENTS</Text>
            <Text style={styles.cardContent}>
              {[report.tutorFeedback, report.additionalComments].filter(Boolean).join('\n\n')}
            </Text>
          </View>
        ) : null}

        {report.managerComments ? (
          <View style={styles.managerCard} wrap={false}>
            <Text style={styles.managerCardLabel}>CENTRE MANAGER’S COMMENTS</Text>
            <Text style={styles.cardContent}>{report.managerComments}</Text>
          </View>
        ) : null}

        {/* Authorisation block */}
        <View style={styles.authRow} wrap={false}>
          <Text style={styles.authItem}>
            Prepared by: <Text style={styles.authItemBold}>{tutor.name || '—'}</Text>
          </Text>
          <Text style={styles.authItem}>
            Approved by: <Text style={styles.authItemBold}>{approver?.name || '—'}</Text>
          </Text>
          <Text style={styles.authItem}>
            Date: <Text style={styles.authItemBold}>{approvedDateStr}</Text>
          </Text>
        </View>

        {/* Footer */}
        <View style={styles.footerBar} fixed>
          <Text style={styles.footerText}>{centre.name}</Text>
          <Text style={styles.footerText}>Confidential – Parent/Guardian use only</Text>
          <Text
            style={styles.footerText}
            render={({ pageNumber, totalPages }) =>
              `Report: ${report.id.slice(0, 8)} | Page ${pageNumber} of ${totalPages}`
            }
          />
        </View>
      </Page>
    </Document>
  );
}

export async function renderAssessmentReportPdfBuffer(data: AssessmentReportPdfData): Promise<Buffer> {
  return await renderToBuffer(<AssessmentReportPdf data={data} />);
}
