import { incrementCoveredAbsence } from "./absence-stats";
import { slotsForDate } from "./schedule-for-date";
import { refreshSlotOverrideFromSlot } from "./slot-overrides";
import type { AppData, OpenShift, ScheduleSlot } from "./types";
import { withdrawApprovedTimeOffForPersonOnDate } from "./withdraw-time-off";

/**
 * The board only keeps one week in `data.slots`. A sign-up can be for another week,
 * so fall back to rebuilding that date from templates and saved overrides.
 */
export function resolveOpenShiftSlot(
  data: AppData,
  slotId: string,
  date: string
): ScheduleSlot | undefined {
  return (
    data.slots.find((s) => s.id === slotId) ??
    slotsForDate(data, date).find((s) => s.id === slotId)
  );
}

/** Slots used to check same-day conflicts. The loaded week wins; otherwise rebuild that date. */
export function slotsForAssignmentCheck(data: AppData, date: string): ScheduleSlot[] {
  if (data.slots.some((s) => s.date === date)) return data.slots;
  return slotsForDate(data, date);
}

/** Assign driver to slot and mark the posted open shift filled (mutates `data`). */
export function assignOpenShiftToDriver(
  data: AppData,
  slot: ScheduleSlot,
  driverId: string,
  personName: string,
  openShift: OpenShift
): ScheduleSlot {
  withdrawApprovedTimeOffForPersonOnDate(data, driverId, slot.date);
  if (slot.gapForDriverId && slot.gapForDriverId !== driverId) {
    incrementCoveredAbsence(data, slot.gapForDriverId, slot.date);
  }
  const assigned: ScheduleSlot = {
    ...slot,
    driverId,
    isGap: false,
    gapReason: undefined,
    gapForDriverId: null,
  };
  const idx = data.slots.findIndex((s) => s.id === slot.id);
  if (idx !== -1) data.slots[idx] = assigned;
  refreshSlotOverrideFromSlot(data, assigned);
  openShift.status = "filled";
  openShift.claimedById = driverId;
  openShift.claimedByName = personName;
  openShift.pendingClaimDriverId = null;
  openShift.pendingClaimDriverName = null;
  openShift.pendingClaimAt = null;
  return assigned;
}
