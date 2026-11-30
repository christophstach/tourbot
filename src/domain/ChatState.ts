import * as Schema from "effect/Schema"
import { MessageId } from "./WhatsApp.ts"

/** One turn of recent conversation, so follow-up questions make sense. */
export const Turn = Schema.Struct({
  role: Schema.Literals(["customer", "bot"]),
  text: Schema.String,
})
export type Turn = typeof Turn.Type

/**
 * Everything the bot remembers about one customer, stored as ONE KV value.
 * One key per chat means one write per message, which keeps the bot
 * inside the free KV limit of 1,000 writes per day.
 * Timestamps are epoch milliseconds.
 */
export const ChatState = Schema.Struct({
  history: Schema.Array(Turn),
  recentMessageIds: Schema.Array(MessageId),
  chitchatRepliedAt: Schema.NullOr(Schema.Number),
  guideRepliedAt: Schema.NullOr(Schema.Number),
})
export type ChatState = typeof ChatState.Type

export const emptyChatState: ChatState = {
  history: [],
  recentMessageIds: [],
  chitchatRepliedAt: null,
  guideRepliedAt: null,
}

const ChatStateJson = Schema.fromJsonString(ChatState)
export const decodeChatStateJson = Schema.decodeUnknownEffect(ChatStateJson)
export const encodeChatStateJson = Schema.encodeEffect(ChatStateJson)
