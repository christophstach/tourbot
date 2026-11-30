import type { Settings } from "./tourInfo.ts"

export const MINUTE = 60_000

/** Parses "HH:MM" into minutes after midnight. Invalid input counts as midnight. */
export const parseClock = (value: string): number => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return 0
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return (hours % 24) * 60 + (minutes % 60)
}

/** Minutes after local midnight in the given IANA time zone. */
export const localMinuteOfDay = (epochMs: number, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs))
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0")
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? "0")
  return hour * 60 + minute
}

/** True when the time falls inside the quiet window. Handles windows across midnight (23:00–07:00). */
export const isQuietTime = (epochMs: number, quiet: Settings["quietHours"]): boolean => {
  if (!quiet.enabled) return false
  const start = parseClock(quiet.start)
  const end = parseClock(quiet.end)
  if (start === end) return false
  const now = localMinuteOfDay(epochMs, quiet.timeZone)
  return start < end ? now >= start && now < end : now >= start || now < end
}

/**
 * Moves a planned send time out of quiet hours: to the end of the window plus
 * `spread` (a value in [0, 1) that picks a point within `spreadMinutes`).
 */
export const outsideQuietHours = (epochMs: number, quiet: Settings["quietHours"], spread: number): number => {
  if (!isQuietTime(epochMs, quiet)) return epochMs
  // Walk forward minute by minute; at most one day, so this always ends.
  let t = epochMs - (epochMs % MINUTE)
  for (let i = 0; i < 24 * 60 && isQuietTime(t, quiet); i++) t += MINUTE
  return t + Math.floor(spread * quiet.spreadMinutes) * MINUTE
}

/** A delay in milliseconds within the range; `fraction` is a random value in [0, 1). */
export const delayWithin = (range: { readonly min: number; readonly max: number }, fraction: number): number => {
  const min = Math.max(0, Math.min(range.min, range.max))
  const max = Math.max(range.min, range.max, 0)
  return Math.round((min + (max - min) * fraction) * MINUTE)
}

/** How long "typing…" shows before a reply: a bit longer for longer replies, capped at 20 s. */
export const typingMillis = (reply: string): number => Math.min(20_000, 2_000 + reply.length * 60)
