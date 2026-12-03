import { suggestFillIns } from "./suggestions";
import type { AppData, Person, ScheduleSlot } from "./types";

/**
 * Same people as the schedule’s Fill-in Suggestions for this slot: active on
 * that date, marked available for this weekday and shift type, not on approved
 * time off, and not already on an overlapping route. This list is who gets the
 * open-shift email/SMS and later reminders.
 */
export function peopleEligibleForOpenShiftNotify(
  data: AppData,
  slot: ScheduleSlot
): Person[] {
  return suggestFillIns(data, slot);
}
