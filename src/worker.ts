import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { lineItems, type WebhookItem, webhookItems } from "./bot.ts"
import { ChatRoom } from "./ChatRoom.ts"
import { decodeLineWebhook, lineMessages } from "./domain/Line.ts"
import { decodeWebhookPayload } from "./domain/WhatsApp.ts"
import { isValidLineSignature, isValidSignature } from "./signature.ts"

export default Cloudflare.Worker(
  "TourBot",
  {
    main: import.meta.url,
    compatibility: { flags: ["nodejs_compat"], date: "2026-11-01" },
  },
  // Construction phase: runs at deploy time and on cold start.
  Effect.gen(function* () {
    // Secrets are read from .env at deploy time and bound to the Worker as secret_text.
    // Each channel is optional: without its secrets, its webhook answers 404.
    const appSecret = yield* Config.option(Config.Redacted("APP_SECRET"))
    const verifyToken = yield* Config.option(Config.Redacted("VERIFY_TOKEN"))
    const lineSecret = yield* Config.option(Config.Redacted("LINE_CHANNEL_SECRET"))

    // One Durable Object per chat holds its state and the timer for delayed replies.
    const rooms = yield* ChatRoom

    /** Hands each item to its chat's Durable Object after the response, so the webhook answers at once. */
    const forward = (items: ReadonlyArray<WebhookItem>) =>
      Cloudflare.waitUntil(
        Effect.forEach(
          items,
          (item) => {
            const room = rooms.getByName(item.chat)
            if (item._tag === "Message") return room.receive(item.message)
            if (item._tag === "GuideEcho") return room.guideEcho(item.chat)
            if (item._tag === "ContactCommand") {
              return room.contactCommand(item.chat, item.action, item.admin, item.replyToken)
            }
            if (item._tag === "ContactRecent") return room.contactRecent(item.chat, item.replyToken)
            return room.contactHelp(item.chat, item.replyToken)
          },
          { discard: true },
        ).pipe(Effect.catchCause((cause) => Effect.logError("forwarding to chat failed", cause))),
      )

    // Runtime phase: runs once per HTTP request.
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest
        const url = new URL(request.url, "http://worker")

        // LINE: one POST per batch of events, signed with the channel secret.
        if (url.pathname === "/line" && Option.isSome(lineSecret)) {
          if (request.method !== "POST") return HttpServerResponse.text("Method not allowed", { status: 405 })
          const raw = yield* Effect.option(request.text)
          if (raw._tag === "None") return HttpServerResponse.text("Bad request", { status: 400 })
          const signatureOk = yield* isValidLineSignature(
            lineSecret.value,
            raw.value,
            request.headers["x-line-signature"],
          )
          if (!signatureOk) return HttpServerResponse.text("Bad signature", { status: 401 })
          const payload = yield* Effect.option(decodeLineWebhook(raw.value))
          if (payload._tag === "None") {
            yield* Effect.logWarning("ignoring LINE webhook with unexpected shape")
            return HttpServerResponse.text("OK")
          }
          yield* forward(lineItems(lineMessages(payload.value)))
          return HttpServerResponse.text("OK")
        }

        if (url.pathname !== "/webhook" || Option.isNone(appSecret) || Option.isNone(verifyToken)) {
          return HttpServerResponse.text("Tour bot is running.", { status: url.pathname === "/" ? 200 : 404 })
        }

        // Meta calls GET once to confirm the webhook belongs to you.
        if (request.method === "GET") {
          const challenge = url.searchParams.get("hub.challenge")
          const ok =
            url.searchParams.get("hub.mode") === "subscribe" &&
            url.searchParams.get("hub.verify_token") === Redacted.value(verifyToken.value) &&
            challenge !== null
          return ok ? HttpServerResponse.text(challenge) : HttpServerResponse.text("Forbidden", { status: 403 })
        }

        if (request.method !== "POST") return HttpServerResponse.text("Method not allowed", { status: 405 })

        const raw = yield* Effect.option(request.text)
        if (raw._tag === "None") return HttpServerResponse.text("Bad request", { status: 400 })

        const signatureOk = yield* isValidSignature(appSecret.value, raw.value, request.headers["x-hub-signature-256"])
        if (!signatureOk) return HttpServerResponse.text("Bad signature", { status: 401 })

        const payload = yield* Effect.option(decodeWebhookPayload(raw.value))
        if (payload._tag === "None") {
          // Valid but unknown event type: acknowledge so Meta doesn't retry forever.
          yield* Effect.logWarning("ignoring webhook payload with unexpected shape")
          return HttpServerResponse.text("OK")
        }

        // Answer Meta immediately; each chat's Durable Object does the rest.
        yield* forward(webhookItems(payload.value))
        return HttpServerResponse.text("OK")
      }),
    }
  }),
)
