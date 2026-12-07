function stripTrailingSlash(url: string): string {
  return url.replace(/\/$/, "");
}

/** Host URL of this Next.js app (Render deploy). Used for token links like /my-availability. */
export function appPublicUrl(fallbackOrigin?: string): string {
  const fromEnv = process.env.APP_PUBLIC_URL?.trim();
  if (fromEnv) return stripTrailingSlash(fromEnv);
  if (fallbackOrigin) return stripTrailingSlash(fallbackOrigin);
  return "http://localhost:3000";
}

/**
 * Link shown in driver emails and SMS for announcements, approvals, and reminders.
 * Set DRIVER_PORTAL_URL to override (the live site uses the Google schedule).
 * Otherwise this is the in-app employee schedule.
 */
export function driverPortalUrl(fallbackOrigin?: string): string {
  const portal = process.env.DRIVER_PORTAL_URL?.trim();
  if (portal) return stripTrailingSlash(portal);
  return `${appPublicUrl(fallbackOrigin)}/driver/schedule`;
}

/**
 * Open-shift post and reminder emails/SMS. Always the in-app open-shifts list,
 * not DRIVER_PORTAL_URL.
 */
export function driverOpenShiftsUrl(fallbackOrigin?: string): string {
  return `${appPublicUrl(fallbackOrigin)}/driver/open-shifts`;
}
