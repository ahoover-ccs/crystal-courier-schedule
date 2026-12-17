import { format, parseISO } from "date-fns";
import { isActivePerson, isPersonEffectiveOnDate } from "@/lib/active-people";
import { appendActivity } from "@/lib/activity-log";
import { slotTemplateForSlot } from "@/lib/availability-helpers";
import { sendTransactionalEmail } from "@/lib/email-sender";
import {
  BUSINESS_TIMEZONE,
  REMINDER_SEND_AFTER_HOUR,
  addIsoDays,
  calendarDateInTimeZone,
  formatShortShiftDate,
  hourInTimeZone,
  scheduleForDate,
} from "@/lib/non-default-reminders";
import { effectiveDefaultDriverForDate } from "@/lib/person-roster-dates";
import { isSpecialRouteSlotId } from "@/lib/special-routes";
import type { AppData, Person, TimeOffReminder } from "@/lib/types";
import { formatISODate, weekStartContaining } from "@/lib/week-utils";

/** Calendar days before the first day of a scheduled-out period to send reminders. */
export const TIME_OFF_REMINDER_OFFSETS = [4, 1] as const;

const MAX_CONTIGUOUS_WORKDAYS = 30;

export function timeOffReminderKey(
  driverId: string,
  startDate: string,
  offsetDays: number
): string {
  return `to-${driverId}-${startDate}-${offsetDays}d`;
}

function isWeekday(iso: string): boolean {
  const dow = parseISO(`${iso}T12:00:00`).getDay();
  return dow >= 1 && dow <= 5;
}

function stepWorkday(iso: string, delta: 1 | -1): string {
  let d = addIsoDays(iso, delta);
  while (!isWeekday(d)) {
    d = addIsoDays(d, delta);
  }
  return d;
}

function driverFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

export function formatTimeOffDateList(dates: string[]): string {
  if (dates.length === 0) return "";
  if (dates.length === 1) {
    return format(parseISO(`${dates[0]}T12:00:00`), "EEEE, MMMM d");
  }
  const formatted = dates.map((iso) => format(parseISO(`${iso}T12:00:00`), "EEE, MMM d"));
  if (formatted.length === 2) {
    return `${formatted[0]} and ${formatted[1]}`;
  }
  return `${formatted.slice(0, -1).join(", ")}, and ${formatted[formatted.length - 1]}`;
}

export function timeOffReminderEmailCopy(
  person: Person,
  dates: string[]
): { subject: string; text: string } {
  const firstName = driverFirstName(person.name);
  const dateList = formatTimeOffDateList(dates);
  const subject =
    dates.length === 1
      ? `[Crystal Courier] Reminder: upcoming time off (${formatShortShiftDate(dates[0])})`
      : `[Crystal Courier] Reminder: upcoming time off (${formatShortShiftDate(dates[0])} – ${formatShortShiftDate(dates[dates.length - 1])})`;

  const text = `Hello ${firstName},

Just a reminder, you've got scheduled time off coming up on ${dateList}.

While we hope you enjoy your time off, we ask for a few things before you go:
1. If you drive a company car, we ask that you please CLEAN YOUR VEHICLE. Keep in mind that someone else will likely be driving it so please be respectful and give them a clean environment to work in.
2. Fill up your gas tank.
3. If there is anything special going on with your customers on your days off (i.e. closures, special drop off instructions, etc), please let your fill-in driver and/or management know.

Thank you for your help on these above requests. Enjoy your time away from Crystal Courier!`;

  return { subject, text };
}

export type TimeOffReminderGroup = {
  driverId: string;
  person: Person;
  startDate: string;
  dates: string[];
  offsetDays: number;
};

/**
 * Returns the set of active driver IDs who are scheduled out on `date` —
 * either via an approved time-off request for that date, or because at least
 * one of their default catalog shifts is unassigned or covered by someone else.
 */
function buildOutDriversLookup(data: AppData): (date: string) => Set<string> {
  const weekCache = new Map<string, AppData>();
  const dayCache = new Map<string, Set<string>>();
  const personById = new Map(data.people.map((p) => [p.id, p]));

  const approvedByDate = new Map<string, Set<string>>();
  for (const r of data.timeOffRequests) {
    if (r.status !== "approved") continue;
    let set = approvedByDate.get(r.date);
    if (!set) {
      set = new Set();
      approvedByDate.set(r.date, set);
    }
    set.add(r.driverId);
  }

  return (date: string): Set<string> => {
    const cached = dayCache.get(date);
    if (cached) return cached;

    const out = new Set<string>();
    if (!isWeekday(date)) {
      dayCache.set(date, out);
      return out;
    }

    const approved = approvedByDate.get(date);
    if (approved) {
      for (const driverId of approved) {
        const person = personById.get(driverId);
        if (person && isPersonEffectiveOnDate(person, date)) {
          out.add(driverId);
        }
      }
    }

    const weekStart = formatISODate(weekStartContaining(parseISO(`${date}T12:00:00`)));
    let weekData = weekCache.get(weekStart);
    if (!weekData) {
      weekData = scheduleForDate(data, date);
      weekCache.set(weekStart, weekData);
    }

    for (const slot of weekData.slots) {
      if (slot.date !== date) continue;
      if (isSpecialRouteSlotId(slot.id)) continue;
      const template = slotTemplateForSlot(data, slot);
      if (!template) continue;
      const def = effectiveDefaultDriverForDate(data, date, template);
      if (def && slot.driverId !== def) {
        out.add(def);
      }
    }

    dayCache.set(date, out);
    return out;
  };
}

export function collectTimeOffReminderGroups(
  data: AppData,
  today: string,
  alreadySent: Set<string>
): TimeOffReminderGroup[] {
  const outOnDate = buildOutDriversLookup(data);
  const personById = new Map(data.people.map((p) => [p.id, p]));
  const groups: TimeOffReminderGroup[] = [];

  for (const offsetDays of TIME_OFF_REMINDER_OFFSETS) {
    const startDate = addIsoDays(today, offsetDays);
    if (!isWeekday(startDate)) continue;

    const prevDate = stepWorkday(startDate, -1);
    const prevOut = outOnDate(prevDate);
    const startOut = outOnDate(startDate);

    for (const driverId of startOut) {
      // Only fire relative to the first day of a contiguous string of off workdays.
      if (prevOut.has(driverId)) continue;
      const key = timeOffReminderKey(driverId, startDate, offsetDays);
      if (alreadySent.has(key)) continue;
      const person = personById.get(driverId);
      if (!person || !isActivePerson(person)) continue;

      const dates = [startDate];
      let cursor = startDate;
      for (let i = 1; i < MAX_CONTIGUOUS_WORKDAYS; i++) {
        cursor = stepWorkday(cursor, 1);
        if (!outOnDate(cursor).has(driverId)) break;
        dates.push(cursor);
      }

      groups.push({ driverId, person, startDate, dates, offsetDays });
    }
  }

  return groups.sort(
    (a, b) =>
      a.offsetDays - b.offsetDays ||
      a.person.name.localeCompare(b.person.name, undefined, { sensitivity: "base" })
  );
}

export type TimeOffReminderRunResult = {
  today: string;
  localHour: number;
  sendWindowOpen: boolean;
  sent: number;
  failed: number;
  details: string[];
  pending: string[];
  newRows: TimeOffReminder[];
};

export async function sendTimeOffReminders(params: {
  data: AppData;
  now?: Date;
}): Promise<TimeOffReminderRunResult> {
  const now = params.now ?? new Date();
  const today = calendarDateInTimeZone(now, BUSINESS_TIMEZONE);
  const localHour = hourInTimeZone(now, BUSINESS_TIMEZONE);
  const sendWindowOpen = localHour >= REMINDER_SEND_AFTER_HOUR;

  const sentKeys = new Set((params.data.timeOffReminders ?? []).map((r) => r.key));
  const groups = collectTimeOffReminderGroups(params.data, today, sentKeys);

  const pending = groups.map(
    (g) => `${g.person.name} (${g.offsetDays}d before): ${g.dates.join(", ")}`
  );

  const result: TimeOffReminderRunResult = {
    today,
    localHour,
    sendWindowOpen,
    sent: 0,
    failed: 0,
    details: [],
    pending,
    newRows: [],
  };

  if (!sendWindowOpen || groups.length === 0) {
    return result;
  }

  for (const group of groups) {
    const email = group.person.email?.trim();
    if (!email) {
      result.details.push(`waiting ${group.person.name}: no email on file`);
      continue;
    }

    const { subject, text } = timeOffReminderEmailCopy(group.person, group.dates);
    const stamp = new Date().toISOString();

    const sendResult = await sendTransactionalEmail({
      to: email,
      subject,
      text,
    }).catch((e) => {
      console.error("[time-off reminder email]", e);
      return { ok: false as const, channel: "resend" as const, error: String(e) };
    });

    const delivered = sendResult.ok && sendResult.channel === "resend";
    if (!delivered) {
      console.error(
        "[time-off reminder email]",
        sendResult.ok ? "not delivered (email provider not configured)" : sendResult.error
      );
      result.failed += 1;
      result.details.push(`retry ${group.person.name}: email not delivered`);
      continue;
    }

    const key = timeOffReminderKey(group.driverId, group.startDate, group.offsetDays);
    result.newRows.push({ key, sentAt: stamp });
    sentKeys.add(key);

    const dateLabel =
      group.dates.length === 1
        ? group.dates[0]
        : `${group.dates[0]} … ${group.dates[group.dates.length - 1]} (${group.dates.length} days)`;
    result.details.push(`${group.person.name} (${group.offsetDays}d before): ${dateLabel}`);
    appendActivity(params.data, {
      category: "reminder",
      summary: `Upcoming time-off reminder (${group.offsetDays}d before): ${group.person.name} — ${dateLabel}`,
      detail: "Email sent",
      at: stamp,
    });
  }

  result.sent = result.details.filter(
    (d) => !d.startsWith("retry ") && !d.startsWith("waiting ")
  ).length;
  result.pending = collectTimeOffReminderGroups(params.data, today, sentKeys).map(
    (g) => `${g.person.name} (${g.offsetDays}d before): ${g.dates.join(", ")}`
  );
  return result;
}
