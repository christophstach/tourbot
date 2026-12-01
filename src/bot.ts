import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import type { ChatState, PendingMessage, Turn } from "./domain/ChatState.ts"
import type { Category, Decision } from "./domain/Decision.ts"
import type { StoreError, WhatsAppError } from "./domain/Errors.ts"
import {
  type CustomerInput,
  type IncomingMessage,
  toCustomerInput,
  type WaId,
  WaId as WaIdSchema,
  type WebhookPayload,
} from "./domain/WhatsApp.ts"
import {
  botMayAnswer,
  type ContactAction,
  type ContactCommand,
  HELP_TEXT,
  isAdmin,
  parseContactCommand,
} from "./contacts.ts"
import { delayWithin, MINUTE, outsideQuietHours, typingMillis } from "./schedule.ts"
import { Assistant } from "./services/Assistant.ts"
import { ChatStore } from "./services/ChatStore.ts"
import { Timer } from "./services/Timer.ts"
import { WhatsApp } from "./services/WhatsApp.ts"
import { type ReactionRule, SETTINGS, type Settings } from "./tourInfo.ts"

/** The behaviour settings. Defaults to `SETTINGS` from tourInfo.ts; tests provide their own. */
export const BotSettings = Context.Reference<Settings>("tourbot/BotSettings", { defaultValue: () => SETTINGS })

/** What happened to one webhook item or one delayed run. Used for logs and tests. */
export type Outcome =
  | Category
  | "scheduled"
  | "duplicate"
  | "guide_active"
  | "guide_replied"
  | "chitchat_silent"
  | "reacted"
  | "ignored_reaction"
  | "ignored_contact"
  | "contact_command"
  | "unsupported"
  | "model_failed"
  | "guide_echo"
  | "nothing_pending"
  | "not_due"
  | "failed"

const REMEMBERED_MESSAGE_IDS = 30

/** Keeps the literal type, so every branch of a handler returns `Outcome`. */
const outcome = (value: Outcome): Outcome => value

const isWithin = (since: number | null, minutes: number, now: number): boolean =>
  since !== null && now - since < minutes * MINUTE

/** Adds turns to the conversation: visible in `history` now, and appended to the stored history on save. */
const withTurns = (state: ChatState, historyTurns: number, ...turns: ReadonlyArray<Turn>): ChatState => ({
  ...state,
  history: [...state.history, ...turns].slice(-historyTurns),
  newTurns: [...state.newTurns, ...turns],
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
    case "VoiceNote":
      return "[Customer sent a voice message]"
    case "Reaction":
    case "Unsupported":
      break
  }
  return undefined
}

const voiceNoteReply = `Thanks for the voice message! 😊 If it's about your tour, could you type it out? Otherwise I'll listen to it when I'm back.`

/** When several waiting messages can't be re-judged together, the most important one decides. */
const PRIORITY: Record<Category, number> = { chitchat: 0, tour_question: 1, needs_guide: 2, emergency: 3 }

const mostImportant = (pending: ReadonlyArray<PendingMessage>): Decision =>
  pending.reduce<Decision>((best, item) => (PRIORITY[item.category] >= PRIORITY[best.category] ? item : best), {
    category: "chitchat",
    reply: "",
  })

/**
 * Which message to react to, and with which rule. Each waiting message keeps the emoji the model
 * picked for it; the rule listed first wins (on a tie, the later message). Falls back to the combined decision's emoji on the
 * latest message. Emojis that match no rule mean no reaction.
 */
export const pickReaction = (
  rules: Settings["reactions"]["rules"],
  pending: ReadonlyArray<PendingMessage>,
  combinedEmoji: string | undefined,
): { readonly messageId: PendingMessage["id"]; readonly rule: ReactionRule } | undefined => {
  const priority = (emoji: string | undefined) => rules.findIndex((rule) => rule.emoji === emoji)
  let best: { readonly messageId: PendingMessage["id"]; readonly index: number } | undefined
  for (const item of pending) {
    const index = priority(item.reaction)
    if (index !== -1 && (best === undefined || index <= best.index)) best = { messageId: item.id, index }
  }
  const last = pending.at(-1)
  if (best === undefined && last !== undefined) {
    const index = priority(combinedEmoji)
    if (index !== -1) best = { messageId: last.id, index }
  }
  const rule = best === undefined ? undefined : rules[best.index]
  return best === undefined || rule === undefined ? undefined : { messageId: best.messageId, rule }
}

/** Shows "typing…" (or just blue ticks), waits a moment, then sends. */
const deliver = Effect.fn("Bot.deliver")(function* (to: WaId, lastMessageId: PendingMessage["id"], reply: string) {
  const whatsApp = yield* WhatsApp
  const timer = yield* Timer
  const settings = yield* BotSettings
  // Blue ticks and "typing…" are nice to have; a failure here must not block the reply.
  const receipt = settings.typingIndicator ? whatsApp.showTyping(lastMessageId) : whatsApp.markRead(lastMessageId)
  yield* receipt.pipe(
    Effect.tapError((error) => Effect.logWarning("read receipt failed", error)),
    Effect.ignore,
  )
  if (settings.typingIndicator) yield* timer.pause(typingMillis(reply))
  yield* whatsApp.sendText(to, reply)
})

/**
 * A customer message arrived. Decides what it is right away, then either answers
 * at once (emergency) or plans a delayed reply that covers every waiting message.
 */
export const receiveMessage = Effect.fn("Bot.receiveMessage")(function* (message: IncomingMessage) {
  const assistant = yield* Assistant
  const store = yield* ChatStore
  const timer = yield* Timer
  const settings = yield* BotSettings
  const now = yield* Clock.currentTimeMillis

  const previous = yield* store.get(message.from)
  if (previous.recentMessageIds.includes(message.id)) return outcome("duplicate")

  // Meta may deliver the same message twice; remembering its ID makes handling idempotent.
  let state: ChatState = {
    ...previous,
    recentMessageIds: [...previous.recentMessageIds, message.id].slice(-REMEMBERED_MESSAGE_IDS),
    newMessageIds: [...previous.newMessageIds, message.id],
  }
  const save = (result: Outcome) => store.set(message.from, state).pipe(Effect.as(result))

  // Friends, family, anyone not a customer: the bot never answers, not even with blue ticks.
  if (!botMayAnswer(message.from, state.contact ?? "none", settings.contacts)) {
    return yield* save("ignored_contact")
  }

  // The guide is chatting with this customer personally: stay out of the way.
  if (isWithin(state.guideRepliedAt, settings.humanTakeoverMinutes, now)) {
    return yield* save("guide_active")
  }

  const input = toCustomerInput(message)
  if (input._tag === "Reaction") return yield* save("ignored_reaction")
  const text = describe(input)
  if (text === undefined) return yield* save("unsupported")

  let decision: Decision
  if (input._tag === "VoiceNote") {
    decision = { category: "needs_guide", reply: voiceNoteReply }
  } else {
    const decided = yield* assistant.decide(state.history, text).pipe(Effect.option)
    if (decided._tag === "None") {
      // When in doubt, say nothing: the guide sees the message in the app anyway.
      yield* Effect.logError("model failed; leaving message for the guide")
      return yield* save("model_failed")
    }
    decision = decided.value
  }

  if (decision.category === "emergency") {
    // No delay, no quiet hours. This reply also covers anything still waiting.
    yield* deliver(message.from, message.id, decision.reply)
    const waiting = state.pending.map((item): Turn => ({ role: "customer", text: item.text }))
    state = withTurns(
      { ...state, pending: [], replyAt: null },
      settings.historyTurns,
      ...waiting,
      { role: "customer", text },
      { role: "bot", text: decision.reply },
    )
    yield* Effect.logInfo("EMERGENCY", { from: message.from, text })
    return yield* save("emergency")
  }

  const pendingItem: PendingMessage = {
    id: message.id,
    text,
    receivedAt: now,
    category: decision.category,
    reply: decision.reply,
    ...(decision.reaction === undefined ? {} : { reaction: decision.reaction }),
  }
  const planned = now + delayWithin(settings.replyDelayMinutes[decision.category], yield* Random.next)
  // A more urgent message can pull an earlier reply forward, but every reply
  // still waits a little after the latest message, so bursts get one answer.
  const earliest = state.replyAt === null ? planned : Math.min(state.replyAt, planned)
  const replyAt = outsideQuietHours(
    Math.max(earliest, now + settings.bundleGapMinutes * MINUTE),
    settings.quietHours,
    yield* Random.next,
  )

  state = { ...state, pending: [...state.pending, pendingItem], replyAt }
  yield* timer.wakeAt(replyAt)
  return yield* save("scheduled")
})

/** The timer fired: send one reply for everything this customer wrote since the last one. */
export const sendDueReply = Effect.fn("Bot.sendDueReply")(function* (waId: WaId) {
  const assistant = yield* Assistant
  const whatsApp = yield* WhatsApp
  const store = yield* ChatStore
  const timer = yield* Timer
  const settings = yield* BotSettings
  const now = yield* Clock.currentTimeMillis

  let state = yield* store.get(waId)
  const save = (result: Outcome) => store.set(waId, state).pipe(Effect.as(result))
  const pending = state.pending
  const first = pending[0]
  const last = pending.at(-1)
  if (first === undefined || last === undefined) {
    state = { ...state, replyAt: null }
    return yield* save("nothing_pending")
  }

  // Woken too early (e.g. an older alarm): go back to sleep until the planned time.
  if (state.replyAt !== null && now < state.replyAt - 1_000) {
    yield* timer.wakeAt(state.replyAt)
    return outcome("not_due")
  }

  const customerTurns = pending.map((item): Turn => ({ role: "customer", text: item.text }))
  const done = { ...state, pending: [], replyAt: null }

  // The guide answered personally while the reply was waiting.
  if (state.guideRepliedAt !== null && state.guideRepliedAt >= first.receivedAt) {
    state = withTurns(done, settings.historyTurns, ...customerTurns)
    return yield* save("guide_replied")
  }

  // One message: reuse the decision made when it arrived. Several: judge them together.
  const decision: Decision =
    pending.length === 1
      ? last
      : yield* assistant.decide(state.history, pending.map((item) => item.text).join("\n")).pipe(
          Effect.tapError((error) => Effect.logWarning("combined decision failed; using stored ones", error)),
          Effect.orElseSucceed(() => mostImportant(pending)),
        )

  // At most one emoji reaction per round, like a quick ❤️ from a person: on the message
  // whose rule has the highest priority (photo before story before thanks).
  const reactions = settings.reactions
  const target = pickReaction(reactions.rules, pending, decision.reaction)
  const rule = target?.rule
  const reacts =
    reactions.enabled && target !== undefined && rule !== undefined && !reactions.neverOn.includes(decision.category)
  if (reacts) {
    // A failed reaction must not block the text reply.
    yield* whatsApp.react(waId, target.messageId, rule.emoji).pipe(
      Effect.tapError((error) => Effect.logWarning("reaction failed", error)),
      Effect.ignore,
    )
  }
  const reactionTurn: ReadonlyArray<Turn> = reacts ? [{ role: "bot", text: `[reacted with ${rule.emoji}]` }] : []

  // No text when the rule says the reaction is enough, or chit-chat is still in its cooldown.
  const textSkipped =
    (reacts && !rule.text) ||
    (decision.category === "chitchat" && isWithin(state.chitchatRepliedAt, settings.chitchatCooldownMinutes, now))
  if (textSkipped) {
    state = withTurns(done, settings.historyTurns, ...customerTurns, ...reactionTurn)
    return yield* save(reacts ? "reacted" : "chitchat_silent")
  }

  yield* deliver(waId, last.id, decision.reply)
  state = withTurns(done, settings.historyTurns, ...customerTurns, ...reactionTurn, {
    role: "bot",
    text: decision.reply,
  })
  if (decision.category === "chitchat") state = { ...state, chitchatRepliedAt: now }
  if (decision.category === "needs_guide") {
    yield* Effect.logInfo("NEEDS_GUIDE", { from: waId, text: customerTurns.map((turn) => turn.text).join(" | ") })
  }
  return yield* save(decision.category)
})

/** The guide typed a message in the WhatsApp Business app: pause the bot and drop waiting replies. */
export const receiveGuideEcho = Effect.fn("Bot.receiveGuideEcho")(function* (to: WaId) {
  const store = yield* ChatStore
  const now = yield* Clock.currentTimeMillis
  const state = yield* store.get(to)
  const settings = yield* BotSettings
  const dropped = state.pending.map((item): Turn => ({ role: "customer", text: item.text }))
  yield* store.set(
    to,
    withTurns({ ...state, guideRepliedAt: now, pending: [], replyAt: null }, settings.historyTurns, ...dropped),
  )
  return outcome("guide_echo")
})

const describeMark = (number: WaId, allowed: boolean, mark: string): string =>
  `+${number}: bot ${allowed ? "ANSWERS" : "stays QUIET"} (${mark === "none" ? "default from SETTINGS" : `marked ${mark}`})`

/**
 * The guide sent a command from an admin number about `target`. Runs in the target's chat,
 * stores the mark there, and confirms to the admin.
 */
export const receiveContactCommand = Effect.fn("Bot.receiveContactCommand")(function* (
  target: WaId,
  action: ContactAction,
  admin: WaId,
) {
  const store = yield* ChatStore
  const whatsApp = yield* WhatsApp
  const settings = yield* BotSettings
  const state = yield* store.get(target)
  const mark =
    action === "ignore"
      ? "ignored"
      : action === "allow"
        ? "allowed"
        : action === "reset"
          ? "none"
          : (state.contact ?? "none")
  // An ignored chat also loses anything still waiting, so no late reply slips out.
  const next =
    mark === "ignored" ? { ...state, contact: mark, pending: [], replyAt: null } : { ...state, contact: mark }
  if (action !== "status") yield* store.set(target, next)
  yield* whatsApp.sendText(admin, describeMark(target, botMayAnswer(target, mark, settings.contacts), mark))
  return outcome("contact_command")
})

/** An admin sent something that isn't a command: answer with the command list. */
export const sendContactHelp = Effect.fn("Bot.sendContactHelp")(function* (admin: WaId) {
  const whatsApp = yield* WhatsApp
  yield* whatsApp.sendText(admin, HELP_TEXT)
  return outcome("contact_command")
})

/** One failing item never stops the others; every failure is logged with its type. */
export const safely = <R>(
  effect: Effect.Effect<Outcome, WhatsAppError | StoreError, R>,
): Effect.Effect<Outcome, never, R> =>
  effect.pipe(
    Effect.catchTags({
      WhatsAppError: (error) => Effect.logError("WhatsApp API failed", error).pipe(Effect.as("failed" as const)),
      StoreError: (error) => Effect.logError("store failed", error).pipe(Effect.as("failed" as const)),
    }),
  )

/** One unit of work from a webhook, addressed to a single chat. */
export type WebhookItem =
  | { readonly _tag: "Message"; readonly chat: WaId; readonly message: IncomingMessage }
  | { readonly _tag: "GuideEcho"; readonly chat: WaId }
  | { readonly _tag: "ContactCommand"; readonly chat: WaId; readonly action: ContactAction; readonly admin: WaId }
  | { readonly _tag: "ContactHelp"; readonly chat: WaId }

const asWaId = Schema.decodeSync(WaIdSchema)

/** Messages from an admin number are commands, never customer messages. */
const fromAdmin = (message: IncomingMessage): WebhookItem => {
  const command: ContactCommand = message.text === undefined ? { _tag: "Help" } : parseContactCommand(message.text.body)
  return command._tag === "Contact"
    ? { _tag: "ContactCommand", chat: asWaId(command.number), action: command.action, admin: message.from }
    : { _tag: "ContactHelp", chat: message.from }
}

/** Splits a webhook into per-chat items, so each chat's Durable Object handles its own. */
export const webhookItems = (payload: WebhookPayload, settings: Settings = SETTINGS): ReadonlyArray<WebhookItem> =>
  payload.entry.flatMap((entry) =>
    entry.changes.flatMap((change): ReadonlyArray<WebhookItem> => {
      if (change.field === "smb_message_echoes") {
        return (change.value.message_echoes ?? []).map((echo) => ({ _tag: "GuideEcho", chat: echo.to }))
      }
      if (change.field === "messages") {
        return (change.value.messages ?? []).map((message): WebhookItem =>
          isAdmin(message.from, settings.contacts)
            ? fromAdmin(message)
            : { _tag: "Message", chat: message.from, message },
        )
      }
      return []
    }),
  )
