import * as Data from "effect/Data"

/** A messaging API (WhatsApp Cloud API or LINE Messaging API) rejected a request or could not be reached. */
export class MessengerError extends Data.TaggedError("MessengerError")<{
  readonly channel: "whatsapp" | "line"
  readonly status: number | undefined
  readonly cause: unknown
}> {}

/** The language model failed, or returned something that isn't a valid Decision. */
export class AssistantError extends Data.TaggedError("AssistantError")<{
  readonly reason: "ModelCall" | "BadResponse"
  readonly cause: unknown
}> {}

/** Reading or writing bot state (D1 database) failed. */
export class StoreError extends Data.TaggedError("StoreError")<{
  readonly cause: unknown
}> {}
