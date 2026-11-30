import * as Schema from "effect/Schema"

/** A customer's WhatsApp ID (their phone number in international format, digits only). */
export const WaId = Schema.String.pipe(Schema.brand("WaId"))
export type WaId = typeof WaId.Type

/** WhatsApp's unique ID for a single message (used for de-duplication and read receipts). */
export const MessageId = Schema.String.pipe(Schema.brand("MessageId"))
export type MessageId = typeof MessageId.Type

const Media = Schema.Struct({ caption: Schema.optionalKey(Schema.String) })

/**
 * One incoming message as Meta sends it. Only the fields the bot uses are modelled;
 * everything else in the payload is ignored during decoding.
 */
export const IncomingMessage = Schema.Struct({
  id: MessageId,
  from: WaId,
  type: Schema.String,
  text: Schema.optionalKey(Schema.Struct({ body: Schema.String })),
  image: Schema.optionalKey(Media),
  video: Schema.optionalKey(Media),
})
export type IncomingMessage = typeof IncomingMessage.Type

/** A message the guide typed in the WhatsApp Business app (coexistence echo). */
export const MessageEcho = Schema.Struct({ to: WaId })

export const Change = Schema.Struct({
  field: Schema.String,
  value: Schema.Struct({
    messages: Schema.optionalKey(Schema.Array(IncomingMessage)),
    message_echoes: Schema.optionalKey(Schema.Array(MessageEcho)),
  }),
})

export const WebhookPayload = Schema.Struct({
  entry: Schema.Array(Schema.Struct({ changes: Schema.Array(Change) })),
})
export type WebhookPayload = typeof WebhookPayload.Type

/** Decodes the raw POST body in one step: JSON string → validated payload. */
export const decodeWebhookPayload = Schema.decodeUnknownEffect(Schema.fromJsonString(WebhookPayload))

/** What the bot actually needs to know about a message, as a closed union. */
export type CustomerInput =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Media"; readonly kind: "photo" | "video"; readonly caption: string | undefined }
  | { readonly _tag: "Sticker" }
  | { readonly _tag: "Location" }
  | { readonly _tag: "Reaction" }
  | { readonly _tag: "VoiceNote" }
  | { readonly _tag: "Unsupported"; readonly type: string }

export const toCustomerInput = (message: IncomingMessage): CustomerInput => {
  switch (message.type) {
    case "text":
      return message.text === undefined
        ? { _tag: "Unsupported", type: "text" }
        : { _tag: "Text", text: message.text.body }
    case "image":
      return { _tag: "Media", kind: "photo", caption: message.image?.caption }
    case "video":
      return { _tag: "Media", kind: "video", caption: message.video?.caption }
    case "sticker":
      return { _tag: "Sticker" }
    case "location":
      return { _tag: "Location" }
    case "reaction":
      return { _tag: "Reaction" }
    case "audio":
      return { _tag: "VoiceNote" }
    default:
      return { _tag: "Unsupported", type: message.type }
  }
}
