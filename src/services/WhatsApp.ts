import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import type { ChatId, MessageId } from "../domain/Chat.ts"
import { MessengerError } from "../domain/Errors.ts"
import { postJson } from "./Http.ts"

/** The WhatsApp Cloud API calls the bot uses. `to` is the customer's number (a WhatsApp chat ID). */
export interface WhatsAppShape {
  readonly sendText: (to: ChatId, text: string) => Effect.Effect<void, MessengerError>
  readonly markRead: (messageId: MessageId) => Effect.Effect<void, MessengerError>
  /** Marks the message read and shows "typing…" until the reply is sent (at most 25 s). */
  readonly showTyping: (messageId: MessageId) => Effect.Effect<void, MessengerError>
  /** Reacts to a customer's message with an emoji. */
  readonly react: (to: ChatId, messageId: MessageId, emoji: string) => Effect.Effect<void, MessengerError>
}

export interface WhatsAppConfig {
  readonly token: Redacted.Redacted
  readonly phoneNumberId: string
  readonly graphVersion: string
}

/** The real implementation, talking to Meta's WhatsApp Cloud API. */
export const makeWhatsApp = (config: WhatsAppConfig): WhatsAppShape => {
  const send = (body: Readonly<Record<string, unknown>>): Effect.Effect<void, MessengerError> =>
    postJson(
      `https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`,
      { authorization: `Bearer ${Redacted.value(config.token)}` },
      { messaging_product: "whatsapp", ...body },
    ).pipe(
      Effect.asVoid,
      Effect.mapError((error) => new MessengerError({ channel: "whatsapp", status: error.status, cause: error.cause })),
    )

  return {
    sendText: (to, text) => send({ to, type: "text", text: { body: text } }),
    markRead: (messageId) => send({ status: "read", message_id: messageId }),
    showTyping: (messageId) => send({ status: "read", message_id: messageId, typing_indicator: { type: "text" } }),
    react: (to, messageId, emoji) => send({ to, type: "reaction", reaction: { message_id: messageId, emoji } }),
  }
}
