export type RouteType =
  | "lab"
  | "morning"
  | "afternoon"
  | "allday"
  | "opener"
  | "closer";

export type PersonRole =
  | "owner"
  | "ops_manager"
  | "dispatch"
  | "full_time_driver"
  | "part_time_driver"
  | "on_call_driver";

/** Mon–Fri */
export type WeekdayKey = "mon" | "tue" | "wed" | "thu" | "fri";

export const WEEKDAY_KEYS: WeekdayKey[] = ["mon", "tue", "wed", "thu", "fri"];

/** Per shift type for one day. */
export type DayShiftAvailability = Record<RouteType, boolean>;

/** Mon–Fri × shift types — granular availability for suggestions. */
export type WeeklyShiftAvailability = Record<WeekdayKey, DayShiftAvailability>;

export type AbsenceType = "planned" | "unplanned";

export type Person = {
  id: string;
  name: string;
  role: PersonRole;
  email?: string;
  phone?: string;
  weeklyShiftAvailability: WeeklyShiftAvailability;
  /** Secret token for /my-availability (drivers & on-call). */
  profileToken?: string;
  /** When set (YYYY-MM-DD), person is off the active roster; schedule before this date is unchanged. */
  terminatedAt?: string;
  /** First day this person may appear on the schedule (YYYY-MM-DD). Earlier dates are never backfilled. */
  hiredAt?: string;
};

/** Reusable route catalog (dropdown in schedule rows). */
export type RouteDefinition = {
  id: string;
  name: string;
  routeType: RouteType;
  /** Local start time, "HH:mm". */
  startTime?: string;
  /** Approximate local end time, "HH:mm". */
  approxEndTime?: string;
  /** First calendar day this route is omitted from the live grid (YYYY-MM-DD). Earlier schedule history is kept. */
  retiredAt?: string;
};

export type SlotTemplate = {
  id: string;
  routeDefinitionId: string;
  /** Default assignee per weekday (same route, different drivers on different days). */
  defaultDriversByDay: Record<WeekdayKey, string | null>;
  /** Default company car per weekday (same route, different cars on different days). */
  defaultVehiclesByDay?: Record<WeekdayKey, string | null>;
};

/** Company car / van in the fleet. */
export type Vehicle = {
  id: string;
  name: string;
  plate?: string;
};

export type ScheduleSlot = {
  id: string;
  date: string;
  routeType: RouteType;
  label: string;
  driverId: string | null;
  /** Company car assigned to this shift (independent of the driver). */
  vehicleId?: string | null;
  isGap: boolean;
  gapReason?: string;
  absenceType?: AbsenceType;
  /** Set when gap created by this person's time off — used for coverage stats */
  gapForDriverId?: string | null;
  isOfficeSlot: boolean;
};

export type TimeOffRequest = {
  id: string;
  driverId: string;
  driverName: string;
  date: string;
  routeTypes: RouteType[];
  note?: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  createdAt: string;
};

export type OpenShiftStatus = "open" | "filled" | "cancelled";

export type OpenShift = {
  id: string;
  slotId: string;
  date: string;
  routeType: RouteType;
  label: string;
  status: OpenShiftStatus;
  claimedById: string | null;
  claimedByName: string | null;
  /** Awaits manager/dispatcher approval before assignment */
  pendingClaimDriverId: string | null;
  pendingClaimDriverName: string | null;
  pendingClaimAt: string | null;
  invitedAt: string | null;
  /** Each time Notify team / a reminder was sent (ISO timestamps). */
  teamNotifiedAt?: string[];
  notificationLog: { at: string; channel: string; message: string }[];
};

export type Announcement = {
  id: string;
  subject: string;
  body: string;
  createdAt: string;
  createdByName?: string;
};

export type AbsenceYearStats = {
  personId: string;
  year: number;
  /** Approved time-off days (distinct dates) in this year */
  requestedDayCount: number;
  /** Days others covered this person’s shifts (gaps filled) */
  coveredAbsenceDayCount: number;
};

/** Dedupe for day-before reminders when someone non-default is assigned to a slot */
export type NonDefaultShiftReminder = {
  key: string;
  sentAt: string;
};

/** Dedupe for 4-day and 1-day reminders when a driver is scheduled out */
export type TimeOffReminder = {
  key: string;
  sentAt: string;
};

/** Site-wide activity log (notifications, approvals, roster changes, etc.). */
export type ActivityLogEntry = {
  id: string;
  at: string;
  category: "open_shift" | "time_off" | "reminder" | "announcement" | "roster" | "schedule";
  summary: string;
  detail?: string;
};

/** Team-wide note shown above a day on the weekly route board (management can edit). */
export type ScheduleDayNote = {
  date: string;
  body: string;
  updatedAt: string;
  authorName?: string;
};

export type AppSettings = {
  routeDefinitions: RouteDefinition[];
  slotTemplates: SlotTemplate[];
  fillPriorityIds: string[];
  defaultWeekStart: string;
  /** Company cars that can be assigned to shifts. */
  vehicles?: Vehicle[];
};

/** One-off customer route for a single calendar day (not in the weekly catalog). */
export type SpecialRoute = {
  id: string;
  date: string;
  routeType: RouteType;
  name: string;
  createdAt: string;
};

/** Saved per `ScheduleSlot.id` (date__templateId) so changing weeks does not rebuild away manager edits */
export type SlotOverrideState = {
  driverId: string | null;
  isGap: boolean;
  gapReason?: string;
  absenceType?: AbsenceType;
  gapForDriverId?: string | null;
  /** Present when a car was set or cleared on this cell. */
  vehicleId?: string | null;
  /**
   * The car was dragged off this cell. Empty is not “use the route default” —
   * week changes and Refresh must leave it unassigned.
   */
  vehicleCleared?: boolean;
};

export type AppData = {
  people: Person[];
  slots: ScheduleSlot[];
  timeOffRequests: TimeOffRequest[];
  openShifts: OpenShift[];
  announcements: Announcement[];
  absenceStats: AbsenceYearStats[];
  /** Keys like `nd-{slotId}-{driverId}` once a day-before non-default reminder was sent */
  nonDefaultShiftReminders?: NonDefaultShiftReminder[];
  /** Keys like `to-{driverId}-{startDate}-{4d|1d}` once a scheduled-out reminder was sent */
  timeOffReminders?: TimeOffReminder[];
  /** Chronological site activity (newest first); pruned on write */
  activityLog?: ActivityLogEntry[];
  slotOverrides?: Record<string, SlotOverrideState>;
  scheduleDayNotes?: ScheduleDayNote[];
  /** One-day special routes shown on the weekly grid for that date only. */
  specialRoutes?: SpecialRoute[];
  settings: AppSettings;
};
