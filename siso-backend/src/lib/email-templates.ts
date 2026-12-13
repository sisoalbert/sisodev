import type { EmailMessage } from "./email.ts";
import { EMAIL_TOKEN_TTL_SECONDS } from "./email-tokens.ts";

type TemplateInput = { to: string; code: string };

function layout(heading: string, intro: string, code: string, outro: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f6f6;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111;">
    <table role="presentation" width="100%" style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;">
      <tr><td>
        <h1 style="margin:0 0 16px;font-size:20px;">${heading}</h1>
        <p style="margin:0 0 24px;font-size:15px;line-height:1.5;">${intro}</p>
        <p style="margin:0 0 24px;font-size:32px;letter-spacing:8px;font-weight:600;font-family:ui-monospace,Menlo,monospace;">${code}</p>
        <p style="margin:0;font-size:13px;line-height:1.5;color:#666;">${outro}</p>
      </td></tr>
    </table>
  </body>
</html>`;
}

function minutes(purpose: "verify_email" | "reset_password"): number {
  return Math.round(EMAIL_TOKEN_TTL_SECONDS[purpose] / 60);
}

// `code` is always six digits generated server-side, so it is safe to inline into HTML.
export function verificationEmail({ to, code }: TemplateInput): EmailMessage {
  const mins = minutes("verify_email");
  return {
    to,
    subject: "Verify your Siso email",
    text: `Your Siso verification code is ${code}.\n\nIt expires in ${mins} minutes. If you did not create an account, you can ignore this email.`,
    html: layout(
      "Verify your email",
      "Enter this code in the app to verify your email address.",
      code,
      `This code expires in ${mins} minutes. If you did not create a Siso account, you can ignore this email.`
    ),
  };
}

export function passwordResetEmail({ to, code }: TemplateInput): EmailMessage {
  const mins = minutes("reset_password");
  return {
    to,
    subject: "Reset your Siso password",
    text: `Your Siso password reset code is ${code}.\n\nIt expires in ${mins} minutes. If you did not request this, you can ignore this email and your password will stay the same.`,
    html: layout(
      "Reset your password",
      "Enter this code in the app, together with a new password, to reset your password.",
      code,
      `This code expires in ${mins} minutes. If you did not request a password reset, you can ignore this email and your password will stay the same.`
    ),
  };
}
