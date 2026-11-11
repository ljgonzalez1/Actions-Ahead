/** Strict validation for SMTP administrative message *bodies*, not header fields.
 * Plain text may contain LF, CRLF, and tabs, but no other ASCII controls.
 * The sender/subject still use their stricter one-line validation.
 */
export const MAX_ADMIN_SMTP_BODY = 20_000;

export function validAdminSmtpBody(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
    && value.length <= MAX_ADMIN_SMTP_BODY
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    && !/\r(?!\n)/.test(value);
}

/** HTML derived from untrusted plain text: escape markup before adding line breaks. */
export function adminSmtpBodyHtml(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');
  return `<p>${escaped}</p>`;
}
