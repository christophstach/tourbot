import * as Data from "effect/Data"

/** The WhatsApp Cloud API rejected a request or could not be reached. */
export class WhatsAppError extends Data.TaggedError("WhatsAppError")<{
  readonly status: number | undefined
  readonly cause: unknown
}> {}

/** The language model failed, or returned something that isn't a valid Decision. */
export class AssistantError extends Data.TaggedError("AssistantError")<{
  readonly reason: "ModelCall" | "BadResponse"
  readonly cause: unknown
}> {}

/** Reading or writing bot state (KV) failed. */
export class StoreError extends Data.TaggedError("StoreError")<{
  readonly cause: unknown
}> {}
