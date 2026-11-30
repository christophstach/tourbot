import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import type { ChatState, Turn } from "./domain/ChatState.ts"
import type { Category } from "./domain/Decision.ts"
import type { StoreError, WhatsAppError } from "./domain/Errors.ts"
import {
  type CustomerInput,
  type IncomingMessage,
  toCustomerInput,
  type WaId,
  type WebhookPayload,
} from "./domain/WhatsApp.ts"
import { Assistant } from "./services/Assistant.ts"
import { ChatStore } from "./services/ChatStore.ts"
import { WhatsApp } from "./services/WhatsApp.ts"
import { GUIDE_NAME, SETTINGS } from "./tourInfo.ts"

/** What happened to one webhook item. Used for logs and tests. */
export type Outcome =
  | Category
  | "duplicate"
  | "guide_active"
  | "chitchat_silent"
  | "ignored_reaction"
  | "voice_note"
  | "unsupported"
  | "model_failed"
  | "guide_echo"
  | "failed"

const MINUTE = 60_000
const REMEMBERED_MESSAGE_IDS = 30

const isWithin = (since: number | null, minutes: number, now: number): boolean =>
  since !== null && now - since < minutes * MINUTE

const withTurns = (state: ChatState, ...turns: ReadonlyArray<Turn>): ChatState => ({
  ...state,
  history: [...state.history, ...turns].slice(-SETTINGS.historyTurns),
})

/** Describes non-text messages in words, so the model can react to them. */
const describe = (input: CustomerInput): string | undefined => {
  switch (input._tag) {
    case "Text":
      return input.text
    case "Media":
      return `[Customer sent a ${input.kind}]${input.caption === undefined ? "" : ` Caption: ${input.caption}`}`
    case "Sticker":
      return "[Customer sent a sticker]"
    case "Location":
      return "[Customer shared a location]"
    case "Reaction":
    case "VoiceNote":
    case "Unsupported":
      return undefined
  }
}

const voiceNoteReply = `Thanks for the voice message! 😊 If it's about your tour, could you type it out? Otherwise ${GUIDE_NAME} will listen when they're back.`

const handleMessage = Effect.fn("Bot.handleMessage")(function* (message: IncomingMessage) {
  const whatsApp = yield* WhatsApp
  const assistant = yield* Assistant
  const store = yield* ChatStore
  const now = yield* Clock.currentTimeMillis

  const previous = yield* store.get(message.from)
  if (previous.recentMessageIds.includes(message.id)) return "duplicate" satisfies Outcome

  // Meta may deliver the same message twice; remembering its ID makes handling idempotent.
  let state: ChatState = {
    ...previous,
    recentMessageIds: [...previous.recentMessageIds, message.id].slice(-REMEMBERED_MESSAGE_IDS),
  }
  const save = (outcome: Outcome) => store.set(message.from, state).pipe(Effect.as(outcome))

  // The guide is chatting with this customer personally: stay out of the way.
  if (isWithin(state.guideRepliedAt, SETTINGS.humanTakeoverMinutes, now)) {
    return yield* save("guide_active")
  }

  // Blue ticks are nice to have; a failure here must not block the reply.
  yield* whatsApp.markRead(message.id).pipe(
    Effect.tapError((error) => Effect.logWarning("markRead failed", error)),
    Effect.ignore,
  )

  const input = toCustomerInput(message)
  if (input._tag === "Reaction") return yield* save("ignored_reaction")
  if (input._tag === "VoiceNote") {
    yield* whatsApp.sendText(message.from, voiceNoteReply)
    return yield* save("voice_note")
  }
  const text = describe(input)
  if (text === undefined) return yield* save("unsupported")

  const decision = yield* assistant.decide(state.history, text).pipe(Effect.option)
  if (decision._tag === "None") {
    // When in doubt, say nothing: the guide sees the message in the app anyway.
    yield* Effect.logError("model failed; leaving message for the guide")
    return yield* save("model_failed")
  }
  const { category, reply } = decision.value

  if (category === "chitchat" && isWithin(state.chitchatRepliedAt, SETTINGS.chitchatCooldownMinutes, now)) {
    state = withTurns(state, { role: "customer", text })
    return yield* save("chitchat_silent")
  }

  yield* whatsApp.sendText(message.from, reply)
  state = withTurns(state, { role: "customer", text }, { role: "bot", text: reply })
  if (category === "chitchat") state = { ...state, chitchatRepliedAt: now }
  if (category === "needs_guide") yield* Effect.logInfo("NEEDS_GUIDE", { from: message.from, text })
  return yield* save(category)
})

/** The guide typed a message in the WhatsApp Business app: pause the bot for that chat. */
const handleGuideEcho = Effect.fn("Bot.handleGuideEcho")(function* (to: WaId) {
  const store = yield* ChatStore
  const now = yield* Clock.currentTimeMillis
  const state = yield* store.get(to)
  yield* store.set(to, { ...state, guideRepliedAt: now })
  return "guide_echo" satisfies Outcome
})

/** One failing item never stops the others; every failure is logged with its type. */
const safely = <R>(
  effect: Effect.Effect<Outcome, WhatsAppError | StoreError, R>,
): Effect.Effect<Outcome, never, R> =>
  effect.pipe(
    Effect.catchTags({
      WhatsAppError: (error) => Effect.logError("WhatsApp API failed", error).pipe(Effect.as("failed" as const)),
      StoreError: (error) => Effect.logError("KV store failed", error).pipe(Effect.as("failed" as const)),
    }),
  )

export const handleWebhook = Effect.fn("Bot.handleWebhook")(function* (payload: WebhookPayload) {
  const outcomes: Array<Outcome> = []
  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      if (change.field === "smb_message_echoes") {
        for (const echo of change.value.message_echoes ?? []) {
          outcomes.push(yield* safely(handleGuideEcho(echo.to)))
        }
      } else if (change.field === "messages") {
        for (const message of change.value.messages ?? []) {
          outcomes.push(yield* safely(handleMessage(message)))
        }
      }
    }
  }
  return outcomes
})
