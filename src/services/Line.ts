import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { MessengerError } from "../domain/Errors.ts"
import { getJson, postJson } from "./Http.ts"

/**
 * The LINE Messaging API calls the bot uses. `userId` is the customer's LINE user ID.
 * LINE has no emoji reactions for bots, and the guide's own replies from the
 * LINE Official Account Manager never reach the webhook.
 */
export interface LineShape {
  /** Free answer to a webhook event; the token works once and only for about a minute. */
  readonly reply: (replyToken: string, text: string) => Effect.Effect<void, MessengerError>
  /** Message at any time; counts against the official account's monthly message quota. */
  readonly push: (userId: string, text: string) => Effect.Effect<void, MessengerError>
  /** Shows LINE's loading animation (LINE's "typing…") for 5 to 60 seconds. */
  readonly showLoading: (userId: string, seconds: number) => Effect.Effect<void, MessengerError>
  /** Marks the customer's messages up to this one as read. Needs "Chat" on in the account's response settings. */
  readonly markRead: (readToken: string) => Effect.Effect<void, MessengerError>
  /** The customer's LINE display name (only for users who added the account as a friend). */
  readonly displayName: (userId: string) => Effect.Effect<string, MessengerError>
}

export interface LineConfig {
  readonly channelAccessToken: Redacted.Redacted
}

const textMessage = (text: string) => [{ type: "text", text }]

const decodeProfile = Schema.decodeUnknownEffect(Schema.Struct({ displayName: Schema.String }))

/** The real implementation, talking to the LINE Messaging API. */
export const makeLine = (config: LineConfig): LineShape => {
  const auth = () => ({ authorization: `Bearer ${Redacted.value(config.channelAccessToken)}` })
  const call = (path: string, body: Readonly<Record<string, unknown>>): Effect.Effect<void, MessengerError> =>
    postJson(`https://api.line.me/v2/bot/${path}`, auth(), body).pipe(
      Effect.asVoid,
      Effect.mapError((error) => new MessengerError({ channel: "line", status: error.status, cause: error.cause })),
    )

  return {
    reply: (replyToken, text) => call("message/reply", { replyToken, messages: textMessage(text) }),
    push: (userId, text) => call("message/push", { to: userId, messages: textMessage(text) }),
    showLoading: (userId, seconds) => call("chat/loading/start", { chatId: userId, loadingSeconds: seconds }),
    markRead: (readToken) => call("chat/markAsRead", { markAsReadToken: readToken }),
    displayName: (userId) =>
      getJson(`https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`, auth()).pipe(
        Effect.mapError((error) => new MessengerError({ channel: "line", status: error.status, cause: error.cause })),
        Effect.flatMap((json) =>
          decodeProfile(json).pipe(
            Effect.mapError((cause) => new MessengerError({ channel: "line", status: undefined, cause })),
          ),
        ),
        Effect.map((profile) => profile.displayName),
      ),
  }
}
