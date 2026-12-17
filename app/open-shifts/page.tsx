"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import type { AppData, OpenShift, Person } from "@/lib/types";
import { isActivePerson } from "@/lib/active-people";
import { resolveOpenShiftSlot } from "@/lib/open-shift-assign";
import { routeTimeLineForSlot } from "@/lib/route-catalog";
import { isDriverLike } from "@/lib/roles";

export default function OpenShiftsPage() {
  const pathname = usePathname();
  const isDriverPortal = pathname.startsWith("/driver");
  const [data, setData] = useState<AppData | null>(null);
  const [claimerId, setClaimerId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const loadSeq = useRef(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const seq = ++loadSeq.current;
      const r = await fetch("/api/data", { cache: "no-store" });
      if (!active || !r.ok || seq !== loadSeq.current) return;
      setData(await r.json());
    };
    void load();
    const onFocus = () => void load();
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  const drivers: Person[] = useMemo(
    () =>
      data?.people
        .filter((p) => isActivePerson(p) && isDriverLike(p.role))
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)) ?? [],
    [data]
  );

  useEffect(() => {
    if (claimerId && !drivers.some((p) => p.id === claimerId)) {
      setClaimerId("");
    }
  }, [claimerId, drivers]);

  /** Only shifts managers posted with “Notify team” — still open on the schedule. */
  const postedOpenShifts: OpenShift[] = useMemo(() => {
    if (!data) return [];
    const today = format(new Date(), "yyyy-MM-dd");
    const last = format(addDays(new Date(), 30), "yyyy-MM-dd");
    return data.openShifts
      .filter((o) => {
        if (o.status !== "open") return false;
        if (o.date < today || o.date > last) return false;
        const slot = resolveOpenShiftSlot(data, o.slotId, o.date);
        return Boolean(slot && !slot.driverId);
      })
      .sort((a, b) =>
        a.date === b.date ? a.label.localeCompare(b.label) : a.date.localeCompare(b.date)
      );
  }, [data]);

  const claimOpenShift = async (openShift: OpenShift) => {
    if (!claimerId) {
      setErr("Select who is signing up.");
      return;
    }
    setErr(null);
    setMsg(null);
    const res = await fetch("/api/open-shifts/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ openShiftId: openShift.id, driverId: claimerId }),
    });
    const json = await res.json();
    if (!res.ok) {
      setErr(json.error ?? "Could not claim");
      return;
    }
    setMsg(
      "Sign-up submitted. You’ll be notified when management approves it."
    );
    loadSeq.current += 1;
    setData(json as AppData);
  };

  if (!data) return <p className="text-cc-muted">Loading…</p>;

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="font-serif text-3xl text-cc-navy">Open shifts</h1>
      <p className="mt-2 text-sm text-cc-muted">
        Shifts appear here only after a manager posts them from the schedule using{" "}
        <strong className="font-medium text-cc-ink">Post shifts to fill-in drivers</strong>. Signing up
        submits a request; all requests must be approved by management
        {isDriverPortal ? (
          "."
        ) : (
          <>
            {" "}
            on{" "}
            <Link href="/approvals" className="font-medium text-cc-navy underline decoration-cc-gold/50 hover:decoration-cc-gold">
              Approvals needed
            </Link>
            .
          </>
        )}{" "}
        Only one pending sign-up per shift.
      </p>

      <div className="mt-6 rounded border border-cc-line bg-cc-paper p-4 shadow-sm">
        <label className="block text-sm font-medium text-cc-ink">Signing up as</label>
        <select
          value={claimerId}
          onChange={(e) => setClaimerId(e.target.value)}
          className="mt-1 w-full max-w-md rounded border border-cc-line bg-white px-3 py-2 font-serif"
        >
          <option value="">Select…</option>
          {drivers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {drivers.length === 0 && (
          <p className="mt-2 text-xs text-cc-muted">No driver roles in the roster yet.</p>
        )}
      </div>

      {err && <p className="mt-4 text-sm text-red-700">{err}</p>}
      {msg && <p className="mt-4 text-sm text-green-800">{msg}</p>}

      <ul className="mt-6 space-y-4">
        {postedOpenShifts.length === 0 && (
          <li className="rounded border border-cc-line bg-white px-4 py-6 text-center text-cc-muted">
            No team-posted open shifts in the next 30 days. Select gaps and use Post shifts to
            fill-in drivers on the schedule to list them here.
          </li>
        )}
        {postedOpenShifts.map((o) => {
          const slot = resolveOpenShiftSlot(data, o.slotId, o.date);
          const pendingId = o.pendingClaimDriverId;
          const pendingForSelf = Boolean(claimerId && pendingId === claimerId);
          const pendingForSomeoneElse = Boolean(pendingId && pendingId !== claimerId);
          const timeLine = routeTimeLineForSlot(data, o.slotId);
          return (
            <li key={o.id} className="rounded border border-cc-line bg-white p-4 shadow-sm">
              <p className="font-medium text-cc-navy">{o.label}</p>
              <p className="text-sm text-cc-muted">
                {format(parseISO(o.date), "EEEE, MMMM d, yyyy")}
              </p>
              {timeLine && <p className="text-sm text-cc-ink">{timeLine}</p>}
              {slot?.gapReason && (
                <p className="mt-1 text-xs text-amber-900">{slot.gapReason}</p>
              )}
              {pendingId && (
                <p className="mt-2 text-xs text-amber-900">
                  A sign-up is awaiting approval for {o.pendingClaimDriverName ?? "a driver"}.
                </p>
              )}
              {pendingForSelf && (
                <p className="mt-1 text-xs text-green-800">That’s you — you’ll be notified when it’s approved.</p>
              )}
              <button
                type="button"
                onClick={() => claimOpenShift(o)}
                disabled={!drivers.length || !claimerId || pendingForSomeoneElse || pendingForSelf}
                className="mt-3 rounded bg-cc-navy px-4 py-2 text-sm text-cc-paper hover:bg-cc-navy-deep disabled:opacity-50"
              >
                Sign up for this shift
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
