import * as Schema from "effect/Schema"
import { asMessageId, type CustomerInput, type InboundMessage, lineChat } from "./Chat.ts"

/**
 * The LINE webhook, as the Messaging API sends it. Only the fields the bot uses are modelled;
 * everything else is ignored during decoding.
 * https://developers.line.biz/en/reference/messaging-api/#webhook-event-objects
 */
const LineMessage = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  markAsReadToken: Schema.optionalKey(Schema.String),
})

const LineSource = Schema.Struct({
  type: Schema.String,
  userId: Schema.optionalKey(Schema.String),
})

const LineEvent = Schema.Struct({
  type: Schema.String,
  replyToken: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(LineSource),
  message: Schema.optionalKey(LineMessage),
})

export const LineWebhook = Schema.Struct({ events: Schema.Array(LineEvent) })
export type LineWebhook = typeof LineWebhook.Type

export const decodeLineWebhook = Schema.decodeUnknownEffect(Schema.fromJsonString(LineWebhook))

const toCustomerInput = (message: typeof LineMessage.Type): CustomerInput => {
  switch (message.type) {
    case "text":
      return message.text === undefined ? { _tag: "Unsupported", type: "text" } : { _tag: "Text", text: message.text }
    case "image":
      return { _tag: "Media", kind: "photo", caption: undefined }
    case "video":
      return { _tag: "Media", kind: "video", caption: undefined }
    case "sticker":
      return { _tag: "Sticker" }
    case "location":
      return { _tag: "Location" }
    case "audio":
      return { _tag: "VoiceNote" }
    default:
      return { _tag: "Unsupported", type: message.type }
  }
}

/**
 * The customer messages in a LINE webhook. Only one-to-one chats count: group and
 * multi-person chats, follows, unfollows and other events are left alone.
 */
export const lineMessages = (payload: LineWebhook): ReadonlyArray<InboundMessage> =>
  payload.events.flatMap((event): ReadonlyArray<InboundMessage> => {
    const userId = event.source?.type === "user" ? event.source.userId : undefined
    if (event.type !== "message" || event.message === undefined || userId === undefined) return []
    const message: InboundMessage = {
      id: asMessageId(event.message.id),
      chat: lineChat(userId),
      input: toCustomerInput(event.message),
    }
    return [
      Object.assign(
        message,
        event.replyToken === undefined ? {} : { replyToken: event.replyToken },
        event.message.markAsReadToken === undefined ? {} : { readToken: event.message.markAsReadToken },
      ),
    ]
  })
