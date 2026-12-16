// Formatting shared by notifications (server) and the UI. Times are shown in UK time,
// because the data is for Great Britain's grid.
const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short' });
const shortDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short' });

export const fmtTime = (ms) => time.format(ms);
export const fmtDayTime = (ms) => dayTime.format(ms);
export const fmtDay = (ms) => day.format(ms);
export const fmtShortDay = (ms) => shortDay.format(ms);

/** "Today 13:00", "Tomorrow 02:30" or "Fri 18:00", relative to `now`, in UK time. */
export function fmtWhen(ms, now) {
  const key = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(t);
  if (key(ms) === key(now)) return `Today ${fmtTime(ms)}`;
  if (key(ms) === key(now + 86400_000)) return `Tomorrow ${fmtTime(ms)}`;
  return fmtDayTime(ms);
}

export function fmtDuration(ms) {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Grams of CO2 as "640 g", "1.3 kg" or "2.1 t". */
export function fmtGrams(g) {
  const a = Math.abs(g);
  if (a >= 1e6) return `${(g / 1e6).toFixed(1)} t`;
  if (a >= 1000) return `${(g / 1000).toFixed(a >= 1e4 ? 0 : 1)} kg`;
  return `${Math.round(g)} g`;
}
