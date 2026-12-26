// When a line of a conversation or job file was written (ms): only a whole, real date in the form both
// programs write ("2026-01-31T12:00:00.000Z"), and not one still to come. null for anything else:
// Date.parse alone also reads "0", or a 30th of February as a day in March.
const DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/
// What the clocks of two computers may differ by, and what a program may write late.
const SKEW_MS = 5 * 60_000
export const LATE_MS = 60 * 60_000
// A line much older than what is looked for proves little: the file is read further back.
export const NEAR_MS = 30 * 24 * 3600_000

export function lineDate(raw: unknown, now = Date.now()): number | null {
  if (typeof raw !== 'string' || !DATE.test(raw)) return null
  const at = Date.parse(raw)
  return at <= now + SKEW_MS && new Date(at).toISOString().slice(0, 19) === raw.slice(0, 19) ? at : null
}
