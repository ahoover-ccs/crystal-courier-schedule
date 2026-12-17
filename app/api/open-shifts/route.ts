import { format, parseISO } from "date-fns";
import { NextRequest, NextResponse } from "next/server";
import { appendActivity } from "@/lib/activity-log";
import { ensureDb, writeDb } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email-sender";
import { peopleEligibleForOpenShiftNotify } from "@/lib/open-shift-recipients";
import { routeTimeLineForSlot } from "@/lib/route-catalog";
import { routeTypeDisplayOrder } from "@/lib/route-display-order";
import { driverOpenShiftsUrl } from "@/lib/public-urls";
import { sendTransactionalSms } from "@/lib/sms-sender";
import type { OpenShift, Person, ScheduleSlot } from "@/lib/types";

type LogEntry = OpenShift["notificationLog"][number];

type DriverShiftItem = {
  openShiftId: string;
  slot: ScheduleSlot;
  timeLine: string | null;
  reminder: boolean;
};

function compareSlots(a: ScheduleSlot, b: ScheduleSlot): number {
  const dateCmp = a.date.localeCompare(b.date);
  if (dateCmp !== 0) return dateCmp;
  const typeCmp = routeTypeDisplayOrder(a.routeType) - routeTypeDisplayOrder(b.routeType);
  if (typeCmp !== 0) return typeCmp;
  return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
}

function formatShiftBullet(item: DriverShiftItem): string {
  const day = format(parseISO(`${item.slot.date}T12:00:00`), "EEE M/d");
  return item.timeLine
    ? `• ${day} — ${item.slot.label} (${item.timeLine})`
    : `• ${day} — ${item.slot.label}`;
}

function buildDriverMessages(params: {
  person: Person;
  items: DriverShiftItem[];
  portalUrl: string;
}): { subject: string; text: string; sms: string } {
  const { person, items, portalUrl } = params;

  if (items.length === 1) {
    const { slot, timeLine, reminder } = items[0];
    const subject = reminder
      ? `[Crystal Courier] Reminder: open shift still available — ${slot.label} (${slot.date})`
      : `[Crystal Courier] Open shift: ${slot.label} (${slot.date})`;
    const intro = reminder
      ? "This open shift is still available and we still need help covering it. Would you please consider grabbing it?"
      : "There’s an open route on Crystal Courier’s schedule that we need help covering. Would you please consider grabbing this open shift?";
    const text = `Hi ${person.name},

${intro}

• ${slot.label}
• ${slot.date}
${timeLine ? `• ${timeLine}\n` : ""}
View open shifts: ${portalUrl}

— Crystal Courier`;
    const sms = reminder
      ? `Crystal Courier reminder: ${slot.label} on ${slot.date} is still open. ${portalUrl}`
      : `Crystal Courier: open shift ${slot.label} on ${slot.date}. ${portalUrl}`;
    return { subject, text, sms };
  }

  const newItems = items.filter((i) => !i.reminder);
  const reminderItems = items.filter((i) => i.reminder);
  const count = items.length;
  const remWord = reminderItems.length === 1 ? "reminder" : "reminders";

  let subject: string;
  let bodySection: string;
  let sms: string;

  if (reminderItems.length === 0) {
    subject = `[Crystal Courier] ${count} open shifts available`;
    bodySection = `There are open routes on Crystal Courier’s schedule that we need help covering. Would you please consider grabbing any of these shifts?\n\n${newItems.map(formatShiftBullet).join("\n")}`;
    sms = `Crystal Courier: ${count} open shifts available. ${portalUrl}`;
  } else if (newItems.length === 0) {
    subject = `[Crystal Courier] Reminder: ${count} open shifts still available`;
    bodySection = `These open shifts are still available and we still need help covering them. Would you please consider grabbing any of them?\n\n${reminderItems.map(formatShiftBullet).join("\n")}`;
    sms = `Crystal Courier reminder: ${count} open shifts are still open. ${portalUrl}`;
  } else {
    subject = `[Crystal Courier] ${count} open shifts available (${reminderItems.length} ${remWord})`;
    bodySection = [
      "There are open routes on Crystal Courier’s schedule that we need help covering. Would you please consider grabbing any of these shifts?",
      "",
      "New open shifts:",
      newItems.map(formatShiftBullet).join("\n"),
      "",
      "Reminders (still open):",
      reminderItems.map(formatShiftBullet).join("\n"),
    ].join("\n");
    sms = `Crystal Courier: ${count} open shifts (${newItems.length} new, ${reminderItems.length} ${remWord}). ${portalUrl}`;
  }

  const text = `Hi ${person.name},

${bodySection}

View open shifts: ${portalUrl}

— Crystal Courier`;

  return { subject, text, sms };
}

function parseSlotIds(body: unknown): string[] {
  if (!body || typeof body !== "object") return [];
  const raw = body as { slotIds?: unknown; slotId?: unknown };
  const list = Array.isArray(raw.slotIds)
    ? raw.slotIds
    : typeof raw.slotId === "string"
      ? [raw.slotId]
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Manager: post one or more open shifts and send each eligible driver a single
 * combined email (and SMS, if on file) covering only the shifts they qualify for.
 * Already-posted shifts are treated as reminders.
 */
export async function POST(req: NextRequest) {
  const body = await req.json();
  const slotIds = parseSlotIds(body);
  if (slotIds.length === 0) {
    return NextResponse.json({ error: "Select at least one shift" }, { status: 400 });
  }

  const data = await ensureDb();
  const slots: ScheduleSlot[] = [];
  for (const slotId of slotIds) {
    const slot = data.slots.find((s) => s.id === slotId);
    if (!slot) {
      return NextResponse.json({ error: "Shift not found" }, { status: 404 });
    }
    if (slot.driverId) {
      return NextResponse.json(
        { error: `${slot.label} on ${slot.date} is no longer open` },
        { status: 409 }
      );
    }
    slots.push(slot);
  }
  slots.sort(compareSlots);

  const portalUrl = driverOpenShiftsUrl(new URL(req.url).origin);
  const nowMs = Date.now();
  const stamp = new Date(nowMs).toISOString();

  type Target = {
    openShiftId: string;
    slot: ScheduleSlot;
    reminder: boolean;
    recipientCount: number;
    headerEntry: LogEntry;
    fallbackRow: OpenShift;
  };

  const targets: Target[] = [];
  const byDriver = new Map<string, { person: Person; items: DriverShiftItem[] }>();
  const deliveryLogsByShift = new Map<string, LogEntry[]>();

  // Phase 1: persist all open-shift rows before sending so emailed links resolve immediately.
  slots.forEach((slot, index) => {
    const recipients = peopleEligibleForOpenShiftNotify(data, slot);
    const timeLine = routeTimeLineForSlot(data, slot.id);
    const existing = data.openShifts.find((o) => o.slotId === slot.id && o.status === "open");
    const reminder = Boolean(existing);

    const headerEntry: LogEntry = {
      at: stamp,
      channel: "in-app",
      message: reminder
        ? `Reminder sent: ${slot.label} on ${slot.date} — notified ${recipients.length} person(s) marked available for this shift (email and/or SMS per contact info).`
        : `Open shift posted: ${slot.label} on ${slot.date} — notified ${recipients.length} person(s) marked available for this shift (email and/or SMS per contact info).`,
    };

    let row: OpenShift;
    if (existing) {
      existing.notificationLog.push(headerEntry);
      existing.teamNotifiedAt = [
        ...(existing.teamNotifiedAt ?? (existing.invitedAt ? [existing.invitedAt] : [])),
        stamp,
      ];
      row = existing;
    } else {
      row = {
        id: `os-${nowMs}-${index}`,
        slotId: slot.id,
        date: slot.date,
        routeType: slot.routeType,
        label: slot.label,
        status: "open",
        claimedById: null,
        claimedByName: null,
        pendingClaimDriverId: null,
        pendingClaimDriverName: null,
        pendingClaimAt: null,
        invitedAt: stamp,
        teamNotifiedAt: [stamp],
        notificationLog: [headerEntry],
      };
      data.openShifts.push(row);
    }

    deliveryLogsByShift.set(row.id, []);
    targets.push({
      openShiftId: row.id,
      slot,
      reminder,
      recipientCount: recipients.length,
      headerEntry,
      fallbackRow: row,
    });

    for (const person of recipients) {
      let entry = byDriver.get(person.id);
      if (!entry) {
        entry = { person, items: [] };
        byDriver.set(person.id, entry);
      }
      entry.items.push({ openShiftId: row.id, slot, timeLine, reminder });
    }
  });

  await writeDb(data);

  // Phase 2: send one email (and SMS, if on file) per unique eligible driver.
  const driverBatches = [...byDriver.values()].sort((a, b) =>
    a.person.name.localeCompare(b.person.name, undefined, { sensitivity: "base" })
  );

  let emailsSent = 0;
  let emailsFailed = 0;
  let skippedCount = 0;
  const driverSendLog: LogEntry[] = [];

  for (const { person, items } of driverBatches) {
    const name = person.name;
    const email = person.email?.trim();
    const phone = person.phone?.trim();
    const at = new Date().toISOString();
    const digestNote = items.length > 1 ? ` (digest of ${items.length} shifts)` : "";
    const { subject, text, sms } = buildDriverMessages({ person, items, portalUrl });

    const record = (entry: LogEntry) => {
      driverSendLog.push(entry);
      for (const item of items) {
        deliveryLogsByShift.get(item.openShiftId)?.push(entry);
      }
    };

    if (email) {
      try {
        const result = await sendTransactionalEmail({ to: email, subject, text });
        if (result.ok && result.channel === "resend") {
          emailsSent += 1;
          record({
            at,
            channel: "email",
            message: `Email sent to ${name} <${email}>${digestNote}`,
          });
        } else if (result.ok && result.channel === "log") {
          emailsSent += 1;
          record({
            at,
            channel: "email",
            message: `Email logged for ${name} <${email}>${digestNote} (set RESEND_API_KEY to send)`,
          });
        } else {
          emailsFailed += 1;
          record({
            at,
            channel: "email",
            message: `Email failed for ${name} <${email}>${digestNote}${result.error ? `: ${result.error}` : ""}`,
          });
        }
      } catch (e) {
        console.error("[open-shift email]", e);
        emailsFailed += 1;
        record({
          at,
          channel: "email",
          message: `Email failed for ${name} <${email}>${digestNote}`,
        });
      }
    }

    if (phone) {
      try {
        const result = await sendTransactionalSms({ to: phone, body: sms });
        record({
          at,
          channel: "sms",
          message:
            result.channel === "twilio"
              ? `SMS sent to ${name} (${phone})${digestNote}`
              : `SMS logged for ${name} (${phone})${digestNote} — set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER to send`,
        });
      } catch (e) {
        console.error("[open-shift sms]", e);
        record({
          at,
          channel: "sms",
          message: `SMS failed for ${name} (${phone})${digestNote}`,
        });
      }
    }

    if (!email && !phone) {
      skippedCount += 1;
      record({
        at,
        channel: "in-app",
        message: `Skipped ${name} — no email or phone on file`,
      });
    }
  }

  // Phase 3: reload before appending delivery results so concurrent edits aren't overwritten.
  const latest = await ensureDb();
  const savedRows: OpenShift[] = [];
  for (const target of targets) {
    const saved = latest.openShifts.find((o) => o.id === target.openShiftId);
    const deliveries = deliveryLogsByShift.get(target.openShiftId) ?? [];
    if (saved) {
      saved.notificationLog = [...saved.notificationLog, ...deliveries];
      savedRows.push(saved);
    } else {
      savedRows.push({
        ...target.fallbackRow,
        notificationLog: [...target.fallbackRow.notificationLog, ...deliveries],
      });
    }
  }

  const newCount = targets.filter((t) => !t.reminder).length;
  const reminderCount = targets.filter((t) => t.reminder).length;
  const driverCount = driverBatches.length;

  if (targets.length === 1) {
    const only = targets[0];
    const sendLog = [only.headerEntry, ...(deliveryLogsByShift.get(only.openShiftId) ?? [])];
    appendActivity(latest, {
      category: "open_shift",
      summary: only.reminder
        ? `Reminder sent for open shift: ${only.slot.label} on ${only.slot.date} (${only.recipientCount} eligible)`
        : `Posted open shift: ${only.slot.label} on ${only.slot.date} (${only.recipientCount} eligible)`,
      detail: sendLog.map((n) => `[${n.channel}] ${n.message}`).join("\n"),
    });
  } else {
    const shiftLines = targets.map(
      (t) =>
        `• ${t.slot.label} on ${t.slot.date} (${t.reminder ? "reminder" : "new"}, ${t.recipientCount} eligible)`
    );
    const driverLines = driverSendLog.map((n) => `[${n.channel}] ${n.message}`);
    const label =
      reminderCount === 0
        ? `Posted ${targets.length} open shifts`
        : newCount === 0
          ? `Sent reminders for ${targets.length} open shifts`
          : `Posted ${targets.length} open shifts (${newCount} new, ${reminderCount} reminder${reminderCount === 1 ? "" : "s"})`;
    appendActivity(latest, {
      category: "open_shift",
      summary: `${label} (${driverCount} eligible driver${driverCount === 1 ? "" : "s"})`,
      detail: [...shiftLines, "", ...driverLines].join("\n"),
    });
  }

  await writeDb(latest);

  const singleLog =
    targets.length === 1
      ? [targets[0].headerEntry, ...(deliveryLogsByShift.get(targets[0].openShiftId) ?? [])]
      : driverSendLog;

  return NextResponse.json({
    data: latest,
    openShifts: savedRows,
    openShift: savedRows[0],
    sendLog: singleLog,
    summary: {
      shiftCount: targets.length,
      newCount,
      reminderCount,
      driverCount,
      emailsSent,
      emailsFailed,
      skippedCount,
    },
  });
}
