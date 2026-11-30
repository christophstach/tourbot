import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { HttpServerRequest } from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Redacted from "effect/Redacted"
import { handleWebhook } from "./bot.ts"
import { decodeWebhookPayload } from "./domain/WhatsApp.ts"
import { BotState, MODEL } from "./resources.ts"
import { Assistant, makeAssistant } from "./services/Assistant.ts"
import { ChatStore, makeChatStore } from "./services/ChatStore.ts"
import { makeWhatsApp, WhatsApp } from "./services/WhatsApp.ts"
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
    const whatsAppToken = yield* Config.Redacted("WHATSAPP_TOKEN")
    const appSecret = yield* Config.Redacted("APP_SECRET")
    const verifyToken = yield* Config.Redacted("VERIFY_TOKEN")
    const phoneNumberId = yield* Config.String("PHONE_NUMBER_ID")
    const graphVersion = yield* Config.String("GRAPH_VERSION").pipe(Config.withDefault("v24.0"))

    const kv = yield* Cloudflare.KV.ReadWriteNamespace(BotState)
    const ai = yield* Cloudflare.Workers.AI()

    const whatsApp = makeWhatsApp({ token: whatsAppToken, phoneNumberId, graphVersion })
    const store = makeChatStore({
      get: (key) => kv.get(key),
      put: (key, value, ttlSeconds) => kv.put(key, value, { expirationTtl: ttlSeconds }).pipe(Effect.asVoid),
    })
    const assistant = makeAssistant((messages) =>
      ai.run(MODEL, {
        messages: messages.map(({ role, content }) => ({ role, content })),
        max_tokens: 300,
        temperature: 0.3,
      }),
    )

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

        // Answer Meta immediately; the replies are sent in the background.
        yield* Cloudflare.waitUntil(
          handleWebhook(payload.value).pipe(
            Effect.tap((outcomes) => Effect.logInfo("handled", outcomes)),
            Effect.provideService(WhatsApp, whatsApp),
            Effect.provideService(Assistant, assistant),
            Effect.provideService(ChatStore, store),
          ),
        )
        return HttpServerResponse.text("OK")
      }),
    }
  }).pipe(
    Effect.provide(Cloudflare.KV.ReadWriteNamespaceBinding),
    Effect.provide(Cloudflare.Workers.AIBinding),
  ),
)
