"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { format, parseISO, addDays } from "date-fns";
import type { AppData, Person, RouteType, ScheduleSlot, Vehicle } from "@/lib/types";
import { isActivePerson } from "@/lib/active-people";
import {
  hasPendingTimeOffForSlot,
  isNonDefaultAssignmentForSlot,
} from "@/lib/availability-helpers";
import { roleLabel } from "@/lib/roles";
import { dayNoteForDate } from "@/lib/schedule-day-notes";
import { teamNotifiedNote } from "@/lib/open-shift-notified";
import { suggestFillIns } from "@/lib/suggestions";
import { ScheduleDayHeader } from "./ScheduleDayHeader";
import { SCHEDULE_GRID_COLUMNS } from "@/lib/schedule-grid-layout";
import { formatISODate, isWeekdayISO, weekStartContaining, weekWorkdaysFromWeekStart } from "@/lib/week-utils";
import { ROUTE_TYPE_SHORT_LABELS } from "@/lib/route-types";
import { SPECIAL_ROUTE_TYPES } from "@/lib/special-routes";
import { buildScheduleGridRows } from "@/lib/schedule-grid-rows";
import {
  activeVehicles,
  isNonDefaultVehicleForSlot,
  vehicleById,
  vehicleDisplayName,
} from "@/lib/vehicles";

const SYNC_DEFAULTS_NOTICE =
  "Refreshed from disk: time-off gaps re-applied, then empty cells filled from Settings defaults.";

const slotFirstCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const onSlot = hits.filter((h) => String(h.id).startsWith("slot-"));
  return onSlot.length ? onSlot : hits;
};

function UnassignCanvas({ children }: { children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({
    id: "unassign-pool",
    data: { kind: "pool" as const },
  });
  return (
    <div
      ref={setNodeRef}
      className={`min-h-[70vh] rounded-lg p-1 transition-colors ${
        isOver ? "bg-cc-gold/10 ring-2 ring-cc-gold/35" : ""
      }`}
    >
      {children}
    </div>
  );
}

function routeStyle(rt: RouteType): string {
  switch (rt) {
    case "lab":
      return "border-l-4 border-l-[#4a6fa5] bg-[#eef3fa]";
    case "morning":
      return "border-l-4 border-l-[#2d8a6e] bg-[#ecf8f3]";
    case "afternoon":
      return "border-l-4 border-l-[#b45309] bg-[#fff6e9]";
    case "allday":
      return "border-l-4 border-l-[#6b4c9a] bg-[#f3eef9]";
    case "opener":
      return "border-l-4 border-l-[#0d9488] bg-[#ecfdf8]";
    case "closer":
      return "border-l-4 border-l-[#7c3aed] bg-[#f5f3ff]";
    default:
      return "";
  }
}

function routeLabel(rt: RouteType): string {
  return ROUTE_TYPE_SHORT_LABELS[rt] ?? rt;
}

function DraggableRosterCard({ person }: { person: Person }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `roster-${person.id}`,
    data: { kind: "roster" as const, personId: person.id },
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px,${transform.y}px,0)` }
    : undefined;
  return (
    <button
      type="button"
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      className={`w-full cursor-grab rounded border border-cc-line bg-white px-2 py-1.5 text-left text-sm shadow-sm active:cursor-grabbing ${
        isDragging ? "opacity-60" : ""
      }`}
    >
      <span className="font-medium text-cc-ink">{person.name}</span>
      <span className="ml-2 text-xs text-cc-muted">({roleLabel(person.role)})</span>
    </button>
  );
}

function DraggableFleetCard({ vehicle }: { vehicle: Vehicle }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `fleet-${vehicle.id}`,
    data: { kind: "fleet" as const, vehicleId: vehicle.id },
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px,${transform.y}px,0)` }
    : undefined;
  return (
    <button
      type="button"
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      title={vehicle.plate?.trim() ? vehicle.plate : undefined}
      className={`w-full cursor-grab rounded border border-cc-line bg-white px-2 py-1.5 text-left text-sm shadow-sm active:cursor-grabbing ${
        isDragging ? "opacity-60" : ""
      }`}
    >
      <span className="font-medium text-cc-ink">{vehicle.name}</span>
      {vehicle.plate?.trim() ? (
        <span className="ml-2 text-xs text-cc-muted">{vehicle.plate}</span>
      ) : null}
    </button>
  );
}

function DraggableVehicleChip({
  slotId,
  vehicleId,
  label,
  isNonDefault,
}: {
  slotId: string;
  vehicleId: string;
  label: string;
  isNonDefault: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `vehicle-${slotId}`,
    data: { kind: "vehicle-assign" as const, slotId, vehicleId },
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px,${transform.y}px,0)` }
    : undefined;
  return (
    <button
      type="button"
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      className={`mt-1 w-full cursor-grab bg-transparent px-2 py-0.5 text-left text-[11px] leading-tight active:cursor-grabbing ${
        isNonDefault ? "font-bold text-cc-gold" : "text-cc-navy"
      } ${isDragging ? "opacity-50" : ""}`}
    >
      {label}
    </button>
  );
}

function DraggableAssignChip({
  slotId,
  driverId,
  name,
  isNonDefault,
  isPendingTimeOff,
}: {
  slotId: string;
  driverId: string;
  name: string;
  isNonDefault: boolean;
  isPendingTimeOff: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `assign-${slotId}`,
    data: { kind: "assign" as const, slotId, driverId },
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px,${transform.y}px,0)` }
    : undefined;
  // Pending time off wins over the non-default highlight while approval is in flight.
  const chipColor = isPendingTimeOff
    ? "bg-cc-sky"
    : isNonDefault
      ? "bg-cc-gold"
      : "bg-cc-navy";
  return (
    <button
      type="button"
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      title={isPendingTimeOff ? "Time off requested — pending approval" : undefined}
      className={`mt-1 w-full cursor-grab rounded px-2 py-1 text-left text-sm text-cc-paper active:cursor-grabbing ${chipColor} ${
        isDragging ? "opacity-50" : ""
      }`}
    >
      {name}
    </button>
  );
}

function SlotCell({
  slot,
  occupantName,
  isNonDefaultAssignment,
  isPendingTimeOff,
  vehicleLabel,
  isNonDefaultVehicle,
}: {
  slot: ScheduleSlot;
  occupantName: string | null;
  isNonDefaultAssignment: boolean;
  isPendingTimeOff: boolean;
  vehicleLabel: string | null;
  isNonDefaultVehicle: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `slot-${slot.id}`,
    data: { kind: "slot" as const, slotId: slot.id },
  });
  return (
    <div
      ref={setNodeRef}
      className={`min-h-[3.75rem] rounded border border-dashed border-cc-line p-1 transition-colors ${
        isOver ? "bg-cc-gold/15 ring-2 ring-cc-gold/40" : "bg-white/80"
      } ${slot.isGap && !slot.driverId ? "ring-1 ring-amber-500/50" : ""}`}
    >
      {slot.driverId && occupantName ? (
        <DraggableAssignChip
          slotId={slot.id}
          driverId={slot.driverId}
          name={occupantName}
          isNonDefault={isNonDefaultAssignment}
          isPendingTimeOff={isPendingTimeOff}
        />
      ) : null}
      {slot.vehicleId && vehicleLabel ? (
        <DraggableVehicleChip
          slotId={slot.id}
          vehicleId={slot.vehicleId}
          label={vehicleLabel}
          isNonDefault={isNonDefaultVehicle}
        />
      ) : null}
    </div>
  );
}

export function ScheduleBoard() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [data, setData] = useState<AppData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeDrag, setActiveDrag] = useState<{ label: string } | null>(null);
  const [weekInput, setWeekInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [showSpecialForm, setShowSpecialForm] = useState(false);
  const [specialDate, setSpecialDate] = useState("");
  const [specialType, setSpecialType] = useState<RouteType>("morning");
  const [specialName, setSpecialName] = useState("");
  const [selectedGapIds, setSelectedGapIds] = useState<string[]>([]);
  const weekSwitchSeq = useRef(0);
  const jumpedToCurrentWeek = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetch("/api/data");
      if (!res.ok) throw new Error("Failed to load schedule");
      const json = (await res.json()) as AppData;
      setData(json);
      setWeekInput(json.settings.defaultWeekStart);
      return json;
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Error");
      return null;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (jumpedToCurrentWeek.current) return;
    if (searchParams.get("week") !== "current") return;

    jumpedToCurrentWeek.current = true;
    router.replace("/schedule", { scroll: false });

    void (async () => {
      const json = data ?? (await load());
      if (!json) return;
      const currentWeekStart = formatISODate(weekStartContaining(new Date()));
      if (json.settings.defaultWeekStart === currentWeekStart) return;

      setBusy(true);
      try {
        const res = await fetch("/api/week", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ weekStart: currentWeekStart }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Week change failed");
        setData(body.data as AppData);
        setWeekInput((body.data as AppData).settings.defaultWeekStart);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Error");
      } finally {
        setBusy(false);
      }
    })();
  }, [searchParams, data, load, router]);

  useEffect(() => {
    if (!weekInput || !data) return;
    let targetWeekStart: string;
    try {
      targetWeekStart = formatISODate(weekStartContaining(parseISO(weekInput)));
    } catch {
      return;
    }
    if (targetWeekStart === data.settings.defaultWeekStart) return;

    const seq = ++weekSwitchSeq.current;
    const previousWeekStart = data.settings.defaultWeekStart;

    void (async () => {
      if (seq !== weekSwitchSeq.current) return;
      setBusy(true);
      setLoadError(null);
      setNotice(null);
      try {
        const res = await fetch("/api/week", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ weekStart: targetWeekStart }),
        });
        const json = await res.json();
        if (seq !== weekSwitchSeq.current) return;
        if (!res.ok) throw new Error(json.error ?? "Week change failed");
        setData(json.data as AppData);
        setWeekInput((json.data as AppData).settings.defaultWeekStart);
        const errs = json.errors as string[] | undefined;
        if (errs?.length) {
          setLoadError(`Some defaults could not be applied: ${errs.join(" · ")}`);
        }
        setNotice(SYNC_DEFAULTS_NOTICE);
      } catch (e) {
        if (seq !== weekSwitchSeq.current) return;
        setLoadError(e instanceof Error ? e.message : "Error");
        setWeekInput(previousWeekStart);
      } finally {
        if (seq === weekSwitchSeq.current) {
          setBusy(false);
        }
      }
    })();
  }, [weekInput, data?.settings.defaultWeekStart]);

  const weekDays = useMemo(() => {
    if (!data) return [];
    return weekWorkdaysFromWeekStart(data.settings.defaultWeekStart);
  }, [data]);

  const gridRows = useMemo(() => (data ? buildScheduleGridRows(data) : []), [data]);

  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    data?.people.forEach((p) => m.set(p.id, p.name));
    return m;
  }, [data]);

  const assign = async (slotId: string, driverId: string | null) => {
    setBusy(true);
    try {
      const res = await fetch("/api/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId, driverId }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Assign failed");
      }
      setData(json as AppData);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Assign failed");
    } finally {
      setBusy(false);
    }
  };

  const assignVehicle = async (slotId: string, vehicleId: string | null) => {
    setBusy(true);
    try {
      const res = await fetch("/api/assign-vehicle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId, vehicleId }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Car assign failed");
      }
      setData(json as AppData);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Car assign failed");
    } finally {
      setBusy(false);
    }
  };

  const refreshSchedule = async () => {
    weekSwitchSeq.current += 1;
    setBusy(true);
    setLoadError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sync-defaults", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Refresh failed");
      setData(json.data as AppData);
      setWeekInput((json.data as AppData).settings.defaultWeekStart);
      const errs = json.errors as string[] | undefined;
      if (errs?.length) {
        setLoadError(`Some defaults could not be applied: ${errs.join(" · ")}`);
      }
      setNotice(SYNC_DEFAULTS_NOTICE);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  };

  const jumpWeek = (days: number) => {
    if (!data) return;
    const base = parseISO(data.settings.defaultWeekStart);
    const targetWeekStart = formatISODate(weekStartContaining(addDays(base, days)));
    setWeekInput(targetWeekStart);
  };

  const currentWeekStart = formatISODate(weekStartContaining(new Date()));
  const isViewingCurrentWeek = data?.settings.defaultWeekStart === currentWeekStart;

  const goToCurrentWeek = () => {
    setWeekInput(currentWeekStart);
  };

  const saveDayNote = async (date: string, text: string) => {
    setBusy(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/schedule-day-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, text }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not save note");
      setData(json as AppData);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not save note");
    } finally {
      setBusy(false);
    }
  };

  const openSpecialForm = () => {
    const today = formatISODate(new Date());
    const fallback = weekDays.find((d) => isWeekdayISO(d)) ?? today;
    setSpecialDate(weekDays.includes(today) ? today : fallback);
    setSpecialType("morning");
    setSpecialName("");
    setShowSpecialForm(true);
  };

  const addSpecialRoute = async () => {
    if (!specialDate || !specialName.trim()) {
      setLoadError("Enter a date and a route name.");
      return;
    }
    setBusy(true);
    setLoadError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/special-routes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: specialDate,
          routeType: specialType,
          name: specialName.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not add special route");
      const next = json.data as AppData;
      setData(next);
      setWeekInput(next.settings.defaultWeekStart);
      setShowSpecialForm(false);
      setSpecialName("");
      setNotice(`Special route “${specialName.trim()}” added. Drop a driver on ${specialDate}.`);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not add special route");
    } finally {
      setBusy(false);
    }
  };

  const removeSpecialRoute = async (id: string) => {
    setBusy(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/special-routes/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not remove special route");
      setData(json.data as AppData);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not remove special route");
    } finally {
      setBusy(false);
    }
  };

  const toggleGapSelection = (slotId: string) => {
    setSelectedGapIds((prev) =>
      prev.includes(slotId) ? prev.filter((id) => id !== slotId) : [...prev, slotId]
    );
  };

  const postSelectedOpenShifts = async (slotIds: string[]) => {
    if (slotIds.length === 0) return;
    setBusy(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/open-shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotIds }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Invite failed");
      setData(json.data as AppData);
      setSelectedGapIds([]);
      const summary = json.summary as
        | {
            shiftCount: number;
            driverCount: number;
            emailsFailed: number;
            skippedCount: number;
          }
        | undefined;
      if (summary) {
        const shiftWord = summary.shiftCount === 1 ? "shift" : "shifts";
        const driverWord = summary.driverCount === 1 ? "driver" : "drivers";
        const lead =
          summary.driverCount === 0
            ? `Posted ${summary.shiftCount} ${shiftWord} — no eligible fill-in drivers to notify.`
            : `Notified ${summary.driverCount} ${driverWord} about ${summary.shiftCount} ${shiftWord}.`;
        setNotice(
          [
            lead,
            summary.skippedCount
              ? `Skipped (no contact on file): ${summary.skippedCount}.`
              : "",
            summary.emailsFailed
              ? `Email failed: ${summary.emailsFailed}. Check Open shifts → notification log.`
              : "",
          ]
            .filter(Boolean)
            .join(" ")
        );
      } else {
        setNotice("Team notified.");
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  };

  const onDragStart = (e: DragStartEvent) => {
    const d = e.active.data.current;
    if (d?.kind === "roster") {
      const p = data?.people.find((x) => x.id === d.personId);
      setActiveDrag({ label: p?.name ?? "" });
    } else if (d?.kind === "assign") {
      const p = data?.people.find((x) => x.id === d.driverId);
      setActiveDrag({ label: p?.name ?? "" });
    } else if (d?.kind === "fleet") {
      const v = data ? vehicleById(data, d.vehicleId) : undefined;
      setActiveDrag({ label: v ? vehicleDisplayName(v) : "Car" });
    } else if (d?.kind === "vehicle-assign") {
      const v = data ? vehicleById(data, d.vehicleId) : undefined;
      setActiveDrag({ label: v ? vehicleDisplayName(v) : "Car" });
    }
  };

  const onDragEnd = async (e: DragEndEvent) => {
    setActiveDrag(null);
    const { active, over } = e;
    if (!data) return;
    const activeData = active.data.current as
      | { kind: "roster"; personId: string }
      | { kind: "assign"; slotId: string; driverId: string }
      | { kind: "fleet"; vehicleId: string }
      | { kind: "vehicle-assign"; slotId: string; vehicleId: string }
      | undefined;
    const overData = over?.data.current as
      | { kind: "slot"; slotId: string }
      | { kind: "pool" }
      | undefined;
    if (!activeData) return;

    if (activeData.kind === "assign" && overData?.kind !== "slot") {
      await assign(activeData.slotId, null);
      return;
    }
    if (activeData.kind === "vehicle-assign" && overData?.kind !== "slot") {
      await assignVehicle(activeData.slotId, null);
      return;
    }

    if (overData?.kind !== "slot") return;
    const targetSlotId = overData.slotId;

    if (activeData.kind === "roster") {
      await assign(targetSlotId, activeData.personId);
      return;
    }

    if (activeData.kind === "fleet") {
      await assignVehicle(targetSlotId, activeData.vehicleId);
      return;
    }

    if (activeData.kind === "assign") {
      if (activeData.slotId === targetSlotId) return;
      await assign(activeData.slotId, null);
      await assign(targetSlotId, activeData.driverId);
    }

    if (activeData.kind === "vehicle-assign") {
      if (activeData.slotId === targetSlotId) return;
      await assignVehicle(activeData.slotId, null);
      await assignVehicle(targetSlotId, activeData.vehicleId);
    }
  };

  const gaps = useMemo(() => {
    if (!data) return [];
    return data.slots.filter((s) => !s.driverId && weekDays.includes(s.date));
  }, [data, weekDays]);

  const activeWeekStart = data?.settings.defaultWeekStart;
  useEffect(() => {
    setSelectedGapIds([]);
  }, [activeWeekStart]);

  const activeSelectedGapIds = useMemo(() => {
    const gapIdSet = new Set(gaps.map((g) => g.id));
    return selectedGapIds.filter((id) => gapIdSet.has(id));
  }, [gaps, selectedGapIds]);

  const unpostedGapIds = useMemo(() => {
    if (!data) return [];
    const postedIds = new Set(
      data.openShifts.filter((o) => o.status === "open").map((o) => o.slotId)
    );
    return gaps.filter((g) => !postedIds.has(g.id)).map((g) => g.id);
  }, [data, gaps]);

  if (!data) {
    return (
      <p className="text-cc-muted">{loadError ?? "Loading schedule…"}</p>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={slotFirstCollision}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <UnassignCanvas>
        <div className="flex flex-col gap-6 lg:flex-row">
        <aside className="lg:w-52 lg:shrink-0">
          <h2 className="mb-1.5 font-serif text-base text-cc-navy">Team roster</h2>
          <p className="mb-2 text-[11px] leading-snug text-cc-muted">
            Drag to adjust or cover gaps.
          </p>
          <div className="flex max-h-[36vh] flex-col gap-1 overflow-y-auto rounded border border-cc-line bg-cc-paper p-2 lg:max-h-[42vh]">
            {data.people
              .filter(isActivePerson)
              .slice()
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((p) => (
                <DraggableRosterCard key={p.id} person={p} />
              ))}
          </div>
          <h2 className="mb-1.5 mt-4 font-serif text-base text-cc-navy">Fleet</h2>
          <p className="mb-2 text-[11px] leading-snug text-cc-muted">
            Drag a car onto a shift independently of the driver.
          </p>
          <div className="flex max-h-[28vh] flex-col gap-1 overflow-y-auto rounded border border-cc-line bg-cc-paper p-2">
            {activeVehicles(data).length === 0 && (
              <p className="px-1 py-2 text-xs text-cc-muted">
                Add cars in Settings → Fleet.
              </p>
            )}
            {activeVehicles(data).map((v) => (
              <DraggableFleetCard key={v.id} vehicle={v} />
            ))}
          </div>
        </aside>

        <div className="min-w-0 flex-1">
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs uppercase tracking-wide text-cc-muted">
                Week (pick any day; calendar jumps to that week)
              </label>
              <input
                type="date"
                value={weekInput}
                onChange={(ev) => setWeekInput(ev.target.value)}
                className="mt-1 rounded border border-cc-line bg-white px-2 py-1 font-serif text-cc-ink"
              />
            </div>
            <button
              type="button"
              onClick={() => jumpWeek(-7)}
              disabled={busy || !data}
              className="rounded border border-cc-line bg-white px-3 py-2 text-sm text-cc-ink hover:bg-cc-cream/60 disabled:opacity-50"
            >
              Previous week
            </button>
            <button
              type="button"
              onClick={goToCurrentWeek}
              disabled={busy || !data || isViewingCurrentWeek}
              className="rounded border border-cc-line bg-white px-3 py-2 text-sm text-cc-ink hover:bg-cc-cream/60 disabled:opacity-50"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => jumpWeek(7)}
              disabled={busy || !data}
              className="rounded border border-cc-line bg-white px-3 py-2 text-sm text-cc-ink hover:bg-cc-cream/60 disabled:opacity-50"
            >
              Next week
            </button>
            <button
              type="button"
              onClick={() => refreshSchedule()}
              disabled={busy}
              className="rounded bg-cc-gold px-3 py-2 text-sm font-medium text-white shadow hover:bg-cc-navy disabled:opacity-50"
            >
              Refresh
            </button>
            {busy && <span className="text-sm text-cc-muted">Saving…</span>}
          </div>
          {notice && (
            <p className="mt-2 rounded border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
              {notice}
            </p>
          )}
          {loadError && (
            <p className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {loadError}
            </p>
          )}

          <div className="w-full min-w-0 rounded border border-cc-line bg-cc-paper shadow-sm">
            <div
              className="grid gap-px bg-cc-line"
              style={{ gridTemplateColumns: SCHEDULE_GRID_COLUMNS }}
            >
              <div className="bg-cc-navy px-1.5 py-1.5 text-[10px] font-medium uppercase tracking-wide text-cc-paper">
                Route
              </div>
              {weekDays.map((d) => (
                <ScheduleDayHeader
                  key={d}
                  date={d}
                  note={dayNoteForDate(data, d)}
                  editable
                  busy={busy}
                  onSave={saveDayNote}
                />
              ))}

              {gridRows.map((row) => {
                const isSpecial = row.kind === "special";
                return (
                <Fragment key={row.key}>
                  <div
                    className={`flex flex-col justify-center bg-white px-1.5 py-1.5 text-sm ${routeStyle(row.routeType)}`}
                  >
                    <span className="text-[10px] font-semibold text-cc-muted">
                      {routeLabel(row.routeType)}
                      {isSpecial ? " · Special" : ""}
                    </span>
                    <span className="text-xs leading-tight text-cc-ink">{row.label}</span>
                    {isSpecial && row.special && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void removeSpecialRoute(row.special!.id)}
                        className="mt-1 text-left text-[10px] text-red-700 underline disabled:opacity-50"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  {row.rowSlots.map((slot, i) =>
                    slot ? (
                      <div key={slot.id} className="bg-cc-cream/40 p-0.5">
                        <SlotCell
                          slot={slot}
                          occupantName={slot.driverId ? nameById.get(slot.driverId) ?? "?" : null}
                          isNonDefaultAssignment={
                            isSpecial
                              ? Boolean(slot.driverId)
                              : row.template
                                ? isNonDefaultAssignmentForSlot(row.template, slot, data)
                                : false
                          }
                          isPendingTimeOff={
                            slot.driverId
                              ? hasPendingTimeOffForSlot(data, slot.driverId, slot.date, slot.routeType)
                              : false
                          }
                          vehicleLabel={
                            slot.vehicleId
                              ? (() => {
                                  const v = vehicleById(data, slot.vehicleId);
                                  return v ? vehicleDisplayName(v) : slot.vehicleId;
                                })()
                              : null
                          }
                          isNonDefaultVehicle={isNonDefaultVehicleForSlot(
                            data,
                            slot,
                            row.template
                          )}
                        />
                      </div>
                    ) : (
                      <div
                        key={`empty-${row.key}-${i}`}
                        className={
                          isSpecial
                            ? "bg-zinc-100/80 p-2 text-xs text-cc-muted"
                            : "bg-zinc-100 p-2 text-xs"
                        }
                      >
                        {isSpecial ? "" : "—"}
                      </div>
                    )
                  )}
                </Fragment>
                );
              })}
            </div>
          </div>
          <div className="mt-3">
            {!showSpecialForm ? (
              <button
                type="button"
                disabled={busy}
                onClick={openSpecialForm}
                className="rounded border border-cc-navy px-3 py-2 text-sm text-cc-navy hover:bg-cc-navy/5 disabled:opacity-50"
              >
                Add Special Route
              </button>
            ) : (
              <div className="rounded border border-cc-line bg-cc-paper p-4 shadow-sm">
                <p className="text-sm font-medium text-cc-navy">Add Special Route</p>
                <p className="mt-1 text-xs text-cc-muted">
                  One-day customer work. The row appears on the left; only that date is open for a
                  driver.
                </p>
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1 text-sm text-cc-ink">
                    Date
                    <input
                      type="date"
                      value={specialDate}
                      onChange={(e) => setSpecialDate(e.target.value)}
                      className="rounded border border-cc-line px-2 py-1.5 font-serif"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-cc-ink">
                    Time
                    <select
                      value={specialType}
                      onChange={(e) => setSpecialType(e.target.value as RouteType)}
                      className="rounded border border-cc-line px-2 py-1.5"
                    >
                      {SPECIAL_ROUTE_TYPES.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm text-cc-ink">
                    Name of Route
                    <input
                      value={specialName}
                      onChange={(e) => setSpecialName(e.target.value)}
                      placeholder="e.g. Acme extra pickup"
                      className="rounded border border-cc-line px-2 py-1.5"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void addSpecialRoute()}
                    className="rounded bg-cc-navy px-4 py-1.5 text-sm text-cc-paper hover:bg-cc-navy-deep disabled:opacity-50"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setShowSpecialForm(false)}
                    className="text-sm text-cc-muted underline"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <aside className="lg:w-60 lg:shrink-0">
          <h2 className="mb-1.5 font-serif text-base text-cc-navy">Fill-in Suggestions</h2>
          <ul className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
            {gaps.length === 0 && (
              <li className="rounded border border-cc-line bg-white px-2 py-1.5 text-xs text-cc-muted">
                No open routes this week.
              </li>
            )}
            {gaps.map((slot) => {
              const sug = suggestFillIns(data, slot);
              const posted = data.openShifts.find(
                (o) => o.slotId === slot.id && o.status === "open"
              );
              const notified = posted ? teamNotifiedNote(posted) : null;
              return (
                <li
                  key={slot.id}
                  className="rounded border border-cc-line bg-white p-2 text-xs shadow-sm"
                >
                  <p className="font-medium text-cc-ink">
                    {slot.label} · {format(parseISO(slot.date), "EEE M/d")}
                  </p>
                  {slot.gapReason && (
                    <p className="text-xs text-amber-800">{slot.gapReason}</p>
                  )}
                  <p className="mt-1.5 text-[10px] uppercase text-cc-muted">Suggested</p>
                  <ul className="mt-0.5 space-y-0.5">
                    {sug.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => assign(slot.id, p.id)}
                          className="text-left text-cc-navy underline decoration-cc-gold/50 hover:decoration-cc-gold"
                        >
                          {p.name}
                        </button>
                      </li>
                    ))}
                    {sug.length === 0 && (
                      <li className="text-xs text-cc-muted">No eligible people (overlap).</li>
                    )}
                  </ul>
                  {notified && (
                    <p className="mt-1.5 text-[10px] leading-snug text-cc-muted">{notified}</p>
                  )}
                </li>
              );
            })}
          </ul>

          {gaps.length > 0 && (
            <div className="mt-5">
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <h2 className="font-serif text-base text-cc-navy">Post Open Shifts</h2>
                <div className="flex items-center gap-2 text-[11px]">
                  {unpostedGapIds.length > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setSelectedGapIds(unpostedGapIds)}
                      className="text-cc-navy underline decoration-cc-gold/50 hover:decoration-cc-gold disabled:opacity-50"
                    >
                      Unposted
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setSelectedGapIds(
                        activeSelectedGapIds.length > 0 ? [] : gaps.map((g) => g.id)
                      )
                    }
                    className="text-cc-navy underline decoration-cc-gold/50 hover:decoration-cc-gold disabled:opacity-50"
                  >
                    {activeSelectedGapIds.length > 0 ? "Clear" : "All"}
                  </button>
                </div>
              </div>
              <ul className="max-h-[35vh] divide-y divide-cc-line/60 overflow-y-auto rounded border border-cc-line bg-white shadow-sm">
                {gaps.map((slot) => {
                  const posted = data.openShifts.some(
                    (o) => o.slotId === slot.id && o.status === "open"
                  );
                  const checked = activeSelectedGapIds.includes(slot.id);
                  return (
                    <li key={slot.id}>
                      <label className="flex cursor-pointer items-start gap-2 px-2 py-1.5 text-xs hover:bg-cc-paper/60">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy}
                          onChange={() => toggleGapSelection(slot.id)}
                          className="mt-0.5 shrink-0 accent-cc-navy"
                        />
                        <span className="min-w-0 flex-1 leading-snug text-cc-ink">
                          {slot.label} · {format(parseISO(slot.date), "EEE M/d")}
                        </span>
                        {posted && (
                          <span className="shrink-0 rounded border border-cc-line bg-cc-paper px-1 py-0.5 text-[10px] leading-none text-cc-muted">
                            Posted
                          </span>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
              <button
                type="button"
                disabled={busy || activeSelectedGapIds.length === 0}
                onClick={() => postSelectedOpenShifts(activeSelectedGapIds)}
                className="mt-2 w-full rounded bg-cc-navy px-2.5 py-1.5 text-xs font-medium text-cc-paper hover:bg-cc-navy-deep disabled:cursor-not-allowed disabled:opacity-50"
              >
                {activeSelectedGapIds.length > 0
                  ? `Post shifts to fill-in drivers (${activeSelectedGapIds.length})`
                  : "Post shifts to fill-in drivers"}
              </button>
            </div>
          )}
        </aside>
        </div>
      </UnassignCanvas>
      <DragOverlay>
        {activeDrag ? (
          <div className="rounded border border-cc-gold bg-cc-paper px-3 py-2 shadow-lg">
            {activeDrag.label}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
