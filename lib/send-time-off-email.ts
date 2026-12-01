import { sendTransactionalEmail } from "./email-sender";
import type { RouteType } from "./types";

const DEFAULT_NOTIFY = "orders@crystalcourier.com";

/** Inbox for requests that need a manager to approve them. */
export function opsNotifyEmail(): string {
  return process.env.TIME_OFF_NOTIFY_EMAIL?.trim() || DEFAULT_NOTIFY;
}

function routeLabels(types: RouteType[]): string {
  return types.join(", ");
}

export async function notifyTimeOffRequest(params: {
  driverName: string;
  dates: string[];
  routeTypes: RouteType[];
  note?: string;
}): Promise<{ ok: boolean; channel: "resend" | "log" }> {
  const to = opsNotifyEmail();
  const dateLine =
    params.dates.length === 1
      ? `Date: ${params.dates[0]}`
      : `Dates (${params.dates.length}): ${params.dates.join(", ")}`;
  const subject =
    params.dates.length === 1
      ? `[Action needed] Time off request: ${params.driverName} — ${params.dates[0]}`
      : `[Action needed] Time off request: ${params.driverName} — ${params.dates[0]} … ${params.dates[params.dates.length - 1]}`;
  const text = [
    `Driver: ${params.driverName}`,
    dateLine,
    `Route types: ${routeLabels(params.routeTypes)}`,
    params.note ? `Note: ${params.note}` : "",
    "",
    "Status: pending approval. Review and approve or reject in the app under Approvals Needed.",
    "",
    "This was submitted through the Crystal Courier scheduling app.",
  ]
    .filter(Boolean)
    .join("\n");

  return sendTransactionalEmail({ to, subject, text });
}

export async function notifyShiftSignUpRequest(params: {
  driverName: string;
  label: string;
  date: string;
}): Promise<{ ok: boolean; channel: "resend" | "log" }> {
  const to = opsNotifyEmail();
  const subject = `[Action needed] Open shift sign-up: ${params.driverName} — ${params.label} (${params.date})`;
  const text = [
    `Driver: ${params.driverName}`,
    `Shift: ${params.label}`,
    `Date: ${params.date}`,
    "",
    "Status: pending approval. Review and approve or reject in the app under Approvals Needed.",
    "",
    "This was submitted through the Crystal Courier scheduling app.",
  ].join("\n");

  return sendTransactionalEmail({ to, subject, text });
}
