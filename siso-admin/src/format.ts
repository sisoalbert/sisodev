const numberFormat = new Intl.NumberFormat();
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export const num = (value: number) => numberFormat.format(value);

const smallCostFormat = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumSignificantDigits: 3 });
const costFormat = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/**
 * A cost in USD. OpenRouter reports it in credits, and 1 credit is $1 (docs/admin.md). Tiny costs
 * keep 3 significant digits, so they never round to zero.
 */
export function cost(value: number | null): string {
  if (value === null) return "Unknown";
  return value > 0 && value < 1 ? smallCostFormat.format(value) : costFormat.format(value);
}

/**
 * Rand per US dollar, for the rough rand amounts next to dollar ones. Fixed on purpose: nothing is
 * fetched. Update both lines together when the rate has moved.
 */
export const ZAR_PER_USD = 17.8;
export const ZAR_RATE_DATE = "28 December 2026";

const smallNumberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const moneyNumberFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A USD amount as estimated rand: 0.5 is "≈ R8.90". Tiny amounts keep 3 significant digits, like `cost`. */
export function rand(usd: number): string {
  const value = Math.abs(usd) * ZAR_PER_USD;
  const text = value > 0 && value < 0.1 ? smallNumberFormat.format(value) : moneyNumberFormat.format(value);
  return `≈\u00a0${usd < 0 ? "-" : ""}R${text}`;
}

/** Spending against a limit, both in USD: "≈ R0.22 of R8.90". */
export const randOf = (spent: number, limit: number) => `${rand(spent)} of ${rand(limit).slice(2)}`;

/** Dollars with the rand estimate: "$0.50 (≈ R8.90)". */
export const costWithRand = (usd: number | null) => (usd === null ? cost(usd) : `${cost(usd)} (${rand(usd)})`);

/** "5", "$5.00", "1,000.50" or "-2.5" in whole cents; null when it isn't an amount. */
export function parseCents(input: string): number | null {
  const match = /^(-?)\$?(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match || (match[2] === undefined && match[3] === undefined)) return null;
  const cents = Number((match[2] ?? "0").replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

const centsFormat = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });

/** Whole cents as dollars: 50 is $0.50. */
export const dollars = (cents: number) => centsFormat.format(cents / 100);

export const dateTime = (iso: string | null) => (iso ? dateTimeFormat.format(new Date(iso)) : "—");

export const date = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : "—");

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86400],
  ["month", 30 * 86400],
  ["week", 7 * 86400],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

export function relative(iso: string | null): string {
  if (!iso) return "never";
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return relativeFormat.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

export function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = value / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(undefined, { type: "region" });
  } catch {
    return null;
  }
})();

export function country(code: string | null): string {
  if (!code || code === "??" || code === "XX") return "Unknown";
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
}

const EVENT_LABELS: Record<string, string> = {
  signup: "Signed up",
  login: "Signed in",
  login_failed: "Failed sign-in",
  google_linked: "Linked Google",
  logout: "Signed out",
  logout_all: "Signed out everywhere",
  session_revoked: "Signed out another device",
  password_reset: "Reset password",
  account_deleted: "Deleted account",
  admin_role_changed: "Role changed by admin",
  admin_sessions_revoked: "Signed out by admin",
  admin_ai_limit_changed: "AI limit changed by admin",
  admin_viewed_agent: "Agent viewed by admin",
  admin_viewed_agent_chat: "Agent chat viewed by admin",
};

export const eventLabel = (event: string) => EVENT_LABELS[event] ?? event;
export const EVENT_TYPES = Object.keys(EVENT_LABELS);

export function platformLabel(platform: string | null): string {
  switch (platform) {
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    case "web":
      return "Web";
    default:
      return "Unknown";
  }
}
