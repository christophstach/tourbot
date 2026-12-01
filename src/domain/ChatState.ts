import * as Schema from "effect/Schema"
import { Category } from "./Decision.ts"
import { MessageId } from "./Chat.ts"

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
  /** LINE only: free reply within about a minute. */
  replyToken: Schema.optionalKey(Schema.String),
  /** LINE only: marks the message as read. */
  readToken: Schema.optionalKey(Schema.String),
})
export type PendingMessage = typeof PendingMessage.Type

/** How the guide marked a chat with a command; "none" follows SETTINGS.contacts. */
export type ContactStatus = "none" | "ignored" | "allowed"

/**
 * Everything the bot knows about one customer for one step, read from the database.
 * Handlers return an updated copy; the store persists it. History is append-only:
 * new turns go to `newTurns`, newly handled message IDs to `newMessageIds`.
 * Timestamps are epoch milliseconds.
 */
export interface ChatState {
  /** The latest turns, oldest first (what the model sees as context). */
  readonly history: ReadonlyArray<Turn>
  readonly recentMessageIds: ReadonlyArray<MessageId>
  readonly chitchatRepliedAt: number | null
  readonly guideRepliedAt: number | null
  /** Messages not answered yet, oldest first. */
  readonly pending: ReadonlyArray<PendingMessage>
  readonly contact?: ContactStatus
  /** The customer's name, where the channel tells it (LINE display name). */
  readonly name: string | null
  /** When the customer last wrote (for the guide's "recent" list). */
  readonly lastMessageAt: number | null
  /** When the delayed reply goes out; null when nothing is waiting. */
  readonly replyAt: number | null
  /** Turns added in this step, to be appended to the stored history. */
  readonly newTurns: ReadonlyArray<Turn>
  /** Message IDs handled in this step, remembered for de-duplication. */
  readonly newMessageIds: ReadonlyArray<MessageId>
}

export const emptyChatState: ChatState = {
  history: [],
  recentMessageIds: [],
  chitchatRepliedAt: null,
  guideRepliedAt: null,
  pending: [],
  replyAt: null,
  name: null,
  lastMessageAt: null,
  newTurns: [],
  newMessageIds: [],
}
