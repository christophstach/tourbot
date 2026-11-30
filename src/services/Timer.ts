import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type { StoreError } from "../domain/Errors.ts"

/**
 * Wakes the bot up later for one chat. In production this is the chat's
 * Durable Object alarm; in tests it just records the time.
 */
export interface TimerShape {
  /** Run the delayed reply at this time (epoch ms). Replaces any earlier wake-up. */
  readonly wakeAt: (epochMs: number) => Effect.Effect<void, StoreError>
  /** Wait inside the current run, e.g. while "typing…" is shown. */
  readonly pause: (millis: number) => Effect.Effect<void>
}

export class Timer extends Context.Service<Timer, TimerShape>()("tourbot/Timer") {}
