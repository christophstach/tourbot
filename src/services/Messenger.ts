import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { type ChatId, channelOf, lineUserId, type MessageId } from "../domain/Chat.ts"
import { MessengerError } from "../domain/Errors.ts"
import type { LineShape } from "./Line.ts"
import type { WhatsAppShape } from "./WhatsApp.ts"

/** The message a reply answers: what read receipts and LINE's free reply need. */
export interface MessageRef {
  readonly id: MessageId
  readonly readToken?: string
}

/**
 * Sending to a customer, whatever the channel. The bot logic only talks to this;
 * it picks WhatsApp or LINE from the chat ID.
 */
export interface MessengerShape {
  /** Whether the channel lets the bot react to a message with an emoji (LINE doesn't). */
  readonly canReact: (chat: ChatId) => boolean
  /** Read receipt, plus "typing…" for about `typingMillis` when given. */
  readonly acknowledge: (
    chat: ChatId,
    message: MessageRef,
    typingMillis: number | undefined,
  ) => Effect.Effect<void, MessengerError>
  /** Sends a text. On LINE, a fresh `replyToken` makes it a free reply instead of a push message. */
  readonly sendText: (chat: ChatId, text: string, replyToken?: string) => Effect.Effect<void, MessengerError>
  readonly react: (chat: ChatId, messageId: MessageId, emoji: string) => Effect.Effect<void, MessengerError>
  /** The customer's display name, where the channel tells it (LINE); undefined otherwise. */
  readonly displayName: (chat: ChatId) => Effect.Effect<string | undefined, MessengerError>
}

export class Messenger extends Context.Service<Messenger, MessengerShape>()("tourbot/Messenger") {}

const notConfigured = (channel: "whatsapp" | "line") =>
  Effect.fail(new MessengerError({ channel, status: undefined, cause: `${channel} is not configured` }))

/** LINE's loading animation takes 5 to 60 seconds, in steps of 5. */
const loadingSeconds = (millis: number): number => Math.min(60, Math.max(5, Math.ceil(millis / 5_000) * 5))

/** Routes each chat to its channel. A channel without secrets fails with a clear error. */
export const makeMessenger = (channels: {
  readonly whatsApp: WhatsAppShape | undefined
  readonly line: LineShape | undefined
}): MessengerShape => {
  const { whatsApp, line } = channels
  return {
    canReact: (chat) => channelOf(chat) === "whatsapp",

    acknowledge: (chat, message, typingMillis) => {
      if (channelOf(chat) === "whatsapp") {
        if (whatsApp === undefined) return notConfigured("whatsapp")
        return typingMillis === undefined ? whatsApp.markRead(message.id) : whatsApp.showTyping(message.id)
      }
      if (line === undefined) return notConfigured("line")
      const read = message.readToken === undefined ? Effect.void : line.markRead(message.readToken)
      const typing =
        typingMillis === undefined ? Effect.void : line.showLoading(lineUserId(chat), loadingSeconds(typingMillis))
      return read.pipe(Effect.andThen(typing))
    },

    sendText: (chat, text, replyToken) => {
      if (channelOf(chat) === "whatsapp") {
        return whatsApp === undefined ? notConfigured("whatsapp") : whatsApp.sendText(chat, text)
      }
      if (line === undefined) return notConfigured("line")
      const push = line.push(lineUserId(chat), text)
      if (replyToken === undefined) return push
      // An expired or used reply token is rejected; then the message goes out as a push.
      return line.reply(replyToken, text).pipe(
        Effect.tapError((error) => Effect.logWarning("LINE reply token rejected; sending as push", error)),
        Effect.catch(() => push),
      )
    },

    react: (chat, messageId, emoji) => {
      if (channelOf(chat) === "line") {
        return Effect.fail(new MessengerError({ channel: "line", status: undefined, cause: "LINE has no reactions" }))
      }
      return whatsApp === undefined ? notConfigured("whatsapp") : whatsApp.react(chat, messageId, emoji)
    },

    displayName: (chat) =>
      channelOf(chat) === "line" && line !== undefined ? line.displayName(lineUserId(chat)) : Effect.succeed(undefined),
  }
}
