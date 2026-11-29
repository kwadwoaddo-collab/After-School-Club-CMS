import { Resend } from 'resend';
import { logger } from '@/lib/logger';
import { getBaseUrl } from '@/lib/base-url';

const resendApiKey = process.env.RESEND_API_KEY;
const isResendConfigured = Boolean(resendApiKey && !resendApiKey.startsWith('re_xxx'));
const resend = isResendConfigured ? new Resend(resendApiKey) : null;

const FROM_EMAIL = process.env.FROM_EMAIL || 'noreply@sprintscaleit.co.uk';
const FROM_NAME = process.env.FROM_NAME || 'After School Club';


function escapeHtml(text: string | null | undefined): string {
  if (!text) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function isValidEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email.trim());
}

export interface AssessmentReportEmailParams {
  parentEmail: string;
  parentName: string;
  studentName: string;
  subject: string;
  reportType: string;
  reportDate: string;
  workingLevel?: string;
  centreName: string;
  centreEmail?: string;
  centrePhone?: string;
  pdfBuffer: Buffer;
  pdfFilename?: string;
}

export async function sendAssessmentReportEmail(params: AssessmentReportEmailParams): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const {
    parentEmail,
    parentName,
    studentName,
    subject,
    reportType,
    reportDate,
    workingLevel,
    centreName,
    centreEmail,
    centrePhone,
    pdfBuffer,
    pdfFilename,
  } = params;

  if (!parentEmail) {
    return { success: false, error: 'Parent email is required' };
  }

  const portalUrl = `${getBaseUrl()}/portal`;
  const filename = pdfFilename || `Assessment_Report_${studentName.replace(/[^a-zA-Z0-9_-]/g, '_')}_${reportDate}.pdf`;

  const safeCentreName = escapeHtml(centreName || 'After School Club');
  const safeParentName = escapeHtml(parentName || 'Parent/Guardian');
  const safeStudentName = escapeHtml(studentName);
  const safeSubject = escapeHtml(subject);
  const safeReportType = escapeHtml(reportType);
  const safeReportDate = escapeHtml(reportDate);
  const safeWorkingLevel = escapeHtml(workingLevel);
  const safeCentreEmail = escapeHtml(centreEmail);
  const safeCentrePhone = escapeHtml(centrePhone);

  const html = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1.0"/></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 6px -1px rgba(0,0,0,0.05);">
        <!-- Header -->
        <tr>
          <td style="background:#0f172a;padding:28px 32px;border-bottom:3px solid #14b8a6;">
            <p style="margin:0;color:#14b8a6;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">${safeCentreName}</p>
            <h1 style="margin:6px 0 0;color:#ffffff;font-size:20px;font-weight:600;">Student Assessment Report</h1>
          </td>
        </tr>
        <!-- Body -->
        <tr>
          <td style="padding:32px;">
            <p style="margin:0 0 16px;color:#334155;font-size:15px;line-height:1.5;">Dear ${safeParentName},</p>
            <p style="margin:0 0 20px;color:#334155;font-size:15px;line-height:1.5;">
              Please find attached the latest assessment report for <strong>${safeStudentName}</strong>.
            </p>

            <!-- Summary Box -->
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;border-radius:8px;margin-bottom:24px;border:1px solid #cbd5e1;">
              <tr>
                <td style="padding:16px 20px;">
                  <table width="100%" cellpadding="4" cellspacing="0">
                    <tr>
                      <td style="color:#64748b;font-size:13px;font-weight:600;width:140px;">Student:</td>
                      <td style="color:#1e293b;font-size:13px;font-weight:600;">${safeStudentName}</td>
                    </tr>
                    <tr>
                      <td style="color:#64748b;font-size:13px;font-weight:600;">Subject:</td>
                      <td style="color:#1e293b;font-size:13px;">${safeSubject}</td>
                    </tr>
                    <tr>
                      <td style="color:#64748b;font-size:13px;font-weight:600;">Assessment Type:</td>
                      <td style="color:#1e293b;font-size:13px;">${safeReportType}</td>
                    </tr>
                    <tr>
                      <td style="color:#64748b;font-size:13px;font-weight:600;">Date:</td>
                      <td style="color:#1e293b;font-size:13px;">${safeReportDate}</td>
                    </tr>
                    ${safeWorkingLevel ? `<tr><td style="color:#64748b;font-size:13px;font-weight:600;">Working Level:</td><td style="color:#1e293b;font-size:13px;">${safeWorkingLevel}</td></tr>` : ''}
                  </table>
                </td>
              </tr>
            </table>

            <p style="margin:0 0 20px;color:#334155;font-size:14px;line-height:1.6;">
              The full report is attached as a PDF. You can also view historical reports and track your child's learning journey directly in your Parent Portal.
            </p>

            <table cellpadding="0" cellspacing="0" style="margin:20px 0 28px 0;">
              <tr>
                <td style="border-radius:6px;background:#0f172a;text-align:center;">
                  <a href="${portalUrl}" style="background:#0f172a;border:1px solid #0f172a;font-family:sans-serif;font-size:14px;line-height:14px;font-weight:600;color:#ffffff;text-decoration:none;padding:12px 24px;display:inline-block;border-radius:6px;">View in Parent Portal</a>
                </td>
              </tr>
            </table>

            <p style="margin:0 0 4px;color:#64748b;font-size:13px;line-height:1.5;">
              If you have any questions, please contact us at
              ${safeCentreEmail ? `<a href="mailto:${safeCentreEmail}" style="color:#0f766e;text-decoration:underline;">${safeCentreEmail}</a>` : ''}
              ${safeCentrePhone ? ` or call <strong>${safeCentrePhone}</strong>` : ''}.
            </p>
            <p style="margin:24px 0 0;color:#334155;font-size:14px;">Kind regards,<br/><strong>${safeCentreName || 'The Team'}</strong></p>
          </td>
        </tr>
        <!-- Footer -->
        <tr>
          <td style="background:#0f172a;padding:16px 32px;text-align:center;">
            <p style="margin:0;color:#94a3b8;font-size:11px;">
              ${[safeCentreEmail, safeCentrePhone, 'Confidential – For Parent/Guardian use only'].filter(Boolean).join(' | ')}
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>
  `;

  if (!resend) {
    logger.warn('Resend is not configured (missing or placeholder API key). Skipping live assessment report email dispatch.', {
      parentEmail,
      studentName,
    });
    return { success: true, messageId: 'simulated-resend-disabled' };
  }

  try {
    const cleanFromName = (centreName || FROM_NAME).replace(/[^a-zA-Z0-9 ._-]/g, "").trim() || FROM_NAME;
    const validatedReplyTo = isValidEmail(centreEmail) ? centreEmail!.trim() : undefined;

    const result = await resend.emails.send({
      from: `${cleanFromName} <${FROM_EMAIL}>`,
      to: [parentEmail],
      replyTo: validatedReplyTo,
      subject: `Assessment Report – ${studentName} – ${reportDate}`,
      html,
      attachments: [
        {
          filename,
          content: pdfBuffer,
        },
      ],
    });

    if (result.error) {
      logger.error('Resend returned an error sending assessment report email', result.error);
      return { success: false, error: result.error.message };
    }

    return { success: true, messageId: result.data?.id };
  } catch (err) {
    logger.error('Exception during assessment report email send', err);
    return { success: false, error: err instanceof Error ? err.message : 'Unknown email dispatch error' };
  }
}
