const RESEND_API_URL = "https://api.resend.com/emails";

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

type EmailEnv = Pick<Cloudflare.Env, "RESEND_API_KEY" | "EMAIL_FROM" | "COOKIE_SECURE">;

/**
 * Sends a transactional email through the Resend HTTP API.
 *
 * In local development (COOKIE_SECURE !== "true") with no RESEND_API_KEY configured, the
 * message is printed to the console instead so flows can be tested without sending mail.
 * In production a missing key is an error. Message bodies are never logged in production
 * because they contain one-time codes.
 */
export async function sendEmail(env: EmailEnv, message: EmailMessage): Promise<void> {
  if (!env.RESEND_API_KEY) {
    if (env.COOKIE_SECURE !== "true") {
      console.log(
        JSON.stringify({ event: "email_dev_fallback", to: message.to, subject: message.subject })
      );
      console.log(message.text);
      return;
    }
    throw new Error("RESEND_API_KEY is not configured");
  }

  const response = await fetch(RESEND_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "User-Agent": "siso-backend",
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
  });

  if (!response.ok) {
    throw new Error(`Resend request failed with status ${response.status}`);
  }
}

/** Resend accepts at most 100 messages per batch request. */
export const MAX_EMAIL_BATCH_SIZE = 100;

/**
 * Sends up to MAX_EMAIL_BATCH_SIZE emails in one Resend request (`POST /emails/batch`), so a
 * cron run makes a single subrequest and stays under Resend's per-second rate limit.
 * The whole batch succeeds or fails together. Same dev fallback as `sendEmail`.
 */
export async function sendEmailBatch(env: EmailEnv, messages: EmailMessage[]): Promise<void> {
  if (messages.length === 0) {
    return;
  }
  if (messages.length > MAX_EMAIL_BATCH_SIZE) {
    throw new Error(`At most ${MAX_EMAIL_BATCH_SIZE} emails can be sent in one batch`);
  }

  if (!env.RESEND_API_KEY) {
    if (env.COOKIE_SECURE !== "true") {
      for (const message of messages) {
        console.log(
          JSON.stringify({ event: "email_dev_fallback", to: message.to, subject: message.subject })
        );
        console.log(message.text);
      }
      return;
    }
    throw new Error("RESEND_API_KEY is not configured");
  }

  const response = await fetch(`${RESEND_API_URL}/batch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "User-Agent": "siso-backend",
    },
    body: JSON.stringify(
      messages.map((message) => ({
        from: env.EMAIL_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }))
    ),
  });

  if (!response.ok) {
    throw new Error(`Resend batch request failed with status ${response.status}`);
  }
}
