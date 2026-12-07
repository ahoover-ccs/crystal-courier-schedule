import type { AppData, RouteDefinition, SlotTemplate } from "./types";

/** Keep a valid "HH:mm" clock time; drop anything else. */
export function clockTimeOrUndefined(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const m = /^(\d{2}):(\d{2})/.exec(raw.trim());
  if (!m) return undefined;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${m[1]}:${m[2]}`;
}

export function routeTimeFields(d: {
  startTime?: string;
  approxEndTime?: string;
}): Pick<RouteDefinition, "startTime" | "approxEndTime"> {
  const startTime = clockTimeOrUndefined(d.startTime);
  const approxEndTime = clockTimeOrUndefined(d.approxEndTime);
  return {
    ...(startTime ? { startTime } : {}),
    ...(approxEndTime ? { approxEndTime } : {}),
  };
}

function formatClockTime(hhmm: string): string {
  const [hour, minute] = hhmm.split(":").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(2000, 0, 1, hour, minute));
}

/** One line for an open-shift card, or null when the route has no times yet. */
export function formatRouteTimeLine(start?: string, approxEnd?: string): string | null {
  const startLabel = start ? formatClockTime(start) : null;
  const endLabel = approxEnd ? formatClockTime(approxEnd) : null;
  if (startLabel && endLabel) return `${startLabel} – about ${endLabel}`;
  if (startLabel) return `Starts ${startLabel}`;
  if (endLabel) return `Approximate end ${endLabel}`;
  return null;
}

export function routeTimeLineForSlot(data: AppData, slotId: string): string | null {
  const i = slotId.indexOf("__");
  if (i === -1) return null;
  const template = data.settings.slotTemplates.find((t) => t.id === slotId.slice(i + 2));
  if (!template) return null;
  const def = data.settings.routeDefinitions.find((d) => d.id === template.routeDefinitionId);
  if (!def) return null;
  return formatRouteTimeLine(def.startTime, def.approxEndTime);
}

/** Route is shown on the schedule for this calendar date. */
export function isRouteActiveOnDate(def: RouteDefinition, date: string): boolean {
  return !def.retiredAt || date < def.retiredAt;
}

export function activeRouteDefinitions(definitions: RouteDefinition[]): RouteDefinition[] {
  return definitions.filter((d) => !d.retiredAt);
}

export function isTemplateActiveInWeek(
  template: SlotTemplate,
  definitions: RouteDefinition[],
  weekDays: string[]
): boolean {
  const def = definitions.find((d) => d.id === template.routeDefinitionId);
  if (!def) return false;
  return weekDays.some((d) => isRouteActiveOnDate(def, d));
}
