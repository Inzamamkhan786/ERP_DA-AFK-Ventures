/**
 * Every date and time in the app is shown in Indian Standard Time, whatever timezone the viewer's device is set to.
 * Timestamps are stored as exact moments (UTC) and converted here when shown. Calendar dates with no time of day
 * (such as a delivery date) are shown as they are, so they never slip a day.
 */
export const TZ = 'Asia/Kolkata';

/** 20 Oct 2026, 10:42 am */
export const formatDateTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ });

/** 20 Oct 2026 */
export const formatDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: TZ });

/** 20/10/2026 */
export const formatDateShort = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { timeZone: TZ });

/** A date with no time of day (a delivery date): the calendar day as stored, not shifted by any timezone. */
export const formatDateOnly = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });

/** Tuesday, 20 October: today in India. */
export const todayLong = () => new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });

/** The hour (0-23) it is right now in India, for the morning / afternoon / evening greeting. */
export const hourNow = () => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ }).format(new Date())) % 24;
