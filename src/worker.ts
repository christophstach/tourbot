import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Redacted from "effect/Redacted"
import { webhookItems } from "./bot.ts"
import { ChatRoom } from "./ChatRoom.ts"
import { decodeWebhookPayload } from "./domain/WhatsApp.ts"
import { isValidSignature } from "./signature.ts"

export default Cloudflare.Worker(
  "TourBot",
  {
    main: import.meta.url,
    compatibility: { flags: ["nodejs_compat"], date: "2026-11-01" },
  },
  // Construction phase: runs at deploy time and on cold start.
  Effect.gen(function* () {
    // Secrets are read from .env at deploy time and bound to the Worker as secret_text.
    const appSecret = yield* Config.Redacted("APP_SECRET")
    const verifyToken = yield* Config.Redacted("VERIFY_TOKEN")

    // One Durable Object per chat holds its state and the timer for delayed replies.
    const rooms = yield* ChatRoom

    // Runtime phase: runs once per HTTP request.
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest
        const url = new URL(request.url, "http://worker")

        if (url.pathname !== "/webhook") {
          return HttpServerResponse.text("Tour bot is running.", { status: url.pathname === "/" ? 200 : 404 })
        }

        // Meta calls GET once to confirm the webhook belongs to you.
        if (request.method === "GET") {
          const challenge = url.searchParams.get("hub.challenge")
          const ok =
            url.searchParams.get("hub.mode") === "subscribe" &&
            url.searchParams.get("hub.verify_token") === Redacted.value(verifyToken) &&
            challenge !== null
          return ok ? HttpServerResponse.text(challenge) : HttpServerResponse.text("Forbidden", { status: 403 })
        }

        if (request.method !== "POST") return HttpServerResponse.text("Method not allowed", { status: 405 })

        const raw = yield* Effect.option(request.text)
        if (raw._tag === "None") return HttpServerResponse.text("Bad request", { status: 400 })

        const signatureOk = yield* isValidSignature(appSecret, raw.value, request.headers["x-hub-signature-256"])
        if (!signatureOk) return HttpServerResponse.text("Bad signature", { status: 401 })

        const payload = yield* Effect.option(decodeWebhookPayload(raw.value))
        if (payload._tag === "None") {
          // Valid but unknown event type: acknowledge so Meta doesn't retry forever.
          yield* Effect.logWarning("ignoring webhook payload with unexpected shape")
          return HttpServerResponse.text("OK")
        }

        // Answer Meta immediately; each chat's Durable Object does the rest.
        yield* Cloudflare.waitUntil(
          Effect.forEach(
            webhookItems(payload.value),
            (item) => {
              const room = rooms.getByName(item.chat)
              if (item._tag === "Message") return room.receive(item.message)
              if (item._tag === "GuideEcho") return room.guideEcho(item.chat)
              if (item._tag === "ContactCommand") return room.contactCommand(item.chat, item.action, item.admin)
              return room.contactHelp(item.chat)
            },
            { discard: true },
          ).pipe(Effect.catchCause((cause) => Effect.logError("forwarding to chat failed", cause))),
        )
        return HttpServerResponse.text("OK")
      }),
    }
  }),
)
