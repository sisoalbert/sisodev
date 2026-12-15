import { afterEach, beforeEach } from "vitest";

export type SentEmail = {
  to: string[];
  subject: string;
  text: string;
  html: string;
  from: string;
  authorization: string | null;
};

export const sentEmails: SentEmail[] = [];

// Set to a status code to make the mocked Resend API fail.
export const resendBehavior: { failWithStatus: number | null } = { failWithStatus: null };

const realFetch = globalThis.fetch;

function installMock(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://api.resend.com/")) {
      return realFetch(input, init);
    }

    if (resendBehavior.failWithStatus !== null) {
      return new Response(JSON.stringify({ message: "mock failure" }), {
        status: resendBehavior.failWithStatus,
      });
    }

    const headers = new Headers(init?.headers);
    const authorization = headers.get("Authorization");
    // `/emails` takes one message, `/emails/batch` an array of them.
    const body = JSON.parse(String(init?.body)) as
      | Omit<SentEmail, "authorization">
      | Omit<SentEmail, "authorization">[];
    for (const message of Array.isArray(body) ? body : [body]) {
      sentEmails.push({ ...message, authorization });
    }
    return new Response(JSON.stringify({ id: crypto.randomUUID() }), { status: 200 });
  }) as typeof fetch;
}

beforeEach(() => {
  sentEmails.length = 0;
  resendBehavior.failWithStatus = null;
  installMock();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Extracts the 6-digit code from the most recent email sent to `to`. */
export function latestCodeFor(to: string): string {
  for (let i = sentEmails.length - 1; i >= 0; i--) {
    if (sentEmails[i].to.includes(to)) {
      const match = /\b(\d{6})\b/.exec(sentEmails[i].text);
      if (match) return match[1];
    }
  }
  throw new Error(`No email with a code was sent to ${to}`);
}
