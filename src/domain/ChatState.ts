import * as Schema from "effect/Schema"
import { Category } from "./Decision.ts"
import { MessageId } from "./WhatsApp.ts"

/** One turn of recent conversation, so follow-up questions make sense. */
export const Turn = Schema.Struct({
  role: Schema.Literals(["customer", "bot"]),
  text: Schema.String,
})
export type Turn = typeof Turn.Type

/**
 * A customer message waiting for its delayed reply. The model's decision is
 * stored with it, so a single waiting message needs no second model call.
 */
export const PendingMessage = Schema.Struct({
  id: MessageId,
  text: Schema.String,
  receivedAt: Schema.Number,
  category: Category,
  reply: Schema.String,
  reaction: Schema.optionalKey(Schema.String),
})
export type PendingMessage = typeof PendingMessage.Type

/**
 * Everything the bot remembers about one customer. It lives in that chat's
 * Durable Object, so reads and writes for one chat never race.
 * Timestamps are epoch milliseconds.
 */
export const ChatState = Schema.Struct({
  history: Schema.Array(Turn),
  recentMessageIds: Schema.Array(MessageId),
  chitchatRepliedAt: Schema.NullOr(Schema.Number),
  guideRepliedAt: Schema.NullOr(Schema.Number),
  /** Messages not answered yet, oldest first. */
  pending: Schema.Array(PendingMessage),
  /** Set by the guide's commands; missing means "none" (follow SETTINGS.contacts). */
  contact: Schema.optionalKey(Schema.Literals(["none", "ignored", "allowed"])),
  /** When the delayed reply goes out; null when nothing is waiting. */
  replyAt: Schema.NullOr(Schema.Number),
})
export type ChatState = typeof ChatState.Type

export const emptyChatState: ChatState = {
  history: [],
  recentMessageIds: [],
  chitchatRepliedAt: null,
  guideRepliedAt: null,
  pending: [],
  replyAt: null,
}

const ChatStateJson = Schema.fromJsonString(ChatState)
export const decodeChatStateJson = Schema.decodeUnknownEffect(ChatStateJson)
export const encodeChatStateJson = Schema.encodeEffect(ChatStateJson)
