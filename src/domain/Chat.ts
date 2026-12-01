import * as Schema from "effect/Schema"

/**
 * One customer chat, on any channel. WhatsApp chats are the customer's number
 * (digits only, e.g. "886912345678"); LINE chats are "line:" plus the LINE user ID.
 */
export const ChatId = Schema.String.pipe(Schema.brand("ChatId"))
export type ChatId = typeof ChatId.Type

/** The platform's unique ID for one message (used for de-duplication, read receipts and reactions). */
export const MessageId = Schema.String.pipe(Schema.brand("MessageId"))
export type MessageId = typeof MessageId.Type

export type Channel = "whatsapp" | "line"

const LINE_PREFIX = "line:"

export const asChatId = Schema.decodeSync(ChatId)
export const asMessageId = Schema.decodeSync(MessageId)

export const channelOf = (chat: string): Channel => (chat.startsWith(LINE_PREFIX) ? "line" : "whatsapp")

export const lineChat = (userId: string): ChatId => asChatId(`${LINE_PREFIX}${userId}`)

export const lineUserId = (chat: ChatId): string => chat.slice(LINE_PREFIX.length)

/** What the bot actually needs to know about a message, as a closed union. */
export type CustomerInput =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Media"; readonly kind: "photo" | "video"; readonly caption: string | undefined }
  | { readonly _tag: "Sticker" }
  | { readonly _tag: "Location" }
  | { readonly _tag: "Reaction" }
  | { readonly _tag: "VoiceNote" }
  | { readonly _tag: "Unsupported"; readonly type: string }

/** A customer message from any channel, in the shape the bot logic works with. */
export interface InboundMessage {
  readonly id: MessageId
  readonly chat: ChatId
  readonly input: CustomerInput
  /** LINE: answering with this token within about a minute is free (no push quota). */
  readonly replyToken?: string
  /** LINE: marks the message as read ("Read" in the customer's app). */
  readonly readToken?: string
}
