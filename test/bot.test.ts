import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { handleWebhook, type Outcome } from "../src/bot.ts"
import type { Decision } from "../src/domain/Decision.ts"
import { AssistantError, WhatsAppError } from "../src/domain/Errors.ts"
import { decodeWebhookPayload, type WebhookPayload } from "../src/domain/WhatsApp.ts"
import { Assistant, extractJsonObject, makeAssistant } from "../src/services/Assistant.ts"
import { ChatStore, makeChatStore, makeMemoryKv } from "../src/services/ChatStore.ts"
import { WhatsApp } from "../src/services/WhatsApp.ts"
import { isValidSignature } from "../src/signature.ts"

// ---------- Test doubles ----------

const makeHarness = (decide: () => Effect.Effect<Decision, AssistantError>) => {
  const sent: Array<{ readonly to: string; readonly text: string }> = []
  const read: Array<string> = []
  let failSends = false
  const kv = makeMemoryKv()

  const run = (payload: WebhookPayload): Effect.Effect<ReadonlyArray<Outcome>> =>
    handleWebhook(payload).pipe(
      Effect.provideService(WhatsApp, {
        sendText: (to, text) =>
          failSends
            ? Effect.fail(new WhatsAppError({ status: 500, cause: "boom" }))
            : Effect.sync(() => void sent.push({ to, text })),
        markRead: (id) => Effect.sync(() => void read.push(id)),
      }),
      Effect.provideService(Assistant, { decide: () => decide() }),
      Effect.provideService(ChatStore, makeChatStore(kv)),
    )

  return {
    sent,
    read,
    kv,
    run,
    failSendsFromNowOn: () => {
      failSends = true
    },
  }
}

/** Builds a payload the same way production does: from raw JSON through the Schema. */
const payload = (json: unknown): Effect.Effect<WebhookPayload> =>
  decodeWebhookPayload(JSON.stringify(json)).pipe(Effect.orDie)

const messages = (...items: ReadonlyArray<Record<string, unknown>>) =>
  payload({ entry: [{ changes: [{ field: "messages", value: { messages: items } }] }] })

const text = (id: string, from: string, body: string) => ({ id, from, type: "text", text: { body } })

const reply = (decision: Decision) => () => Effect.succeed(decision)

// ---------- Bot behaviour ----------

describe("bot", () => {
  it.effect("answers tour questions and marks them read", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "Exit 2, Longshan Temple MRT, 9:00 😊" }))
      const outcomes = yield* h.run(yield* messages(text("m1", "886900", "Where do we meet?")))
      expect(outcomes).toEqual(["tour_question"])
      expect(h.sent).toEqual([{ to: "886900", text: "Exit 2, Longshan Temple MRT, 9:00 😊" }])
      expect(h.read).toEqual(["m1"])
    }),
  )

  it.effect("sends only one chit-chat reply within the cooldown", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "What a lovely photo! 😊" }))
      const outcomes = yield* h.run(
        yield* messages(
          { id: "p1", from: "886900", type: "image", image: { caption: "Sunset in Kyoto" } },
          { id: "p2", from: "886900", type: "image", image: {} },
          text("p3", "886900", "and here's my cat"),
        ),
      )
      expect(outcomes).toEqual(["chitchat", "chitchat_silent", "chitchat_silent"])
      expect(h.sent).toHaveLength(1)
    }),
  )

  it.effect("ignores duplicate deliveries from Meta", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "x" }))
      yield* h.run(yield* messages(text("m1", "886900", "hi")))
      const outcomes = yield* h.run(yield* messages(text("m1", "886900", "hi")))
      expect(outcomes).toEqual(["duplicate"])
      expect(h.sent).toHaveLength(1)
    }),
  )

  it.effect("stays quiet after the guide replies personally", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "should not be sent" }))
      yield* h.run(
        yield* payload({
          entry: [{ changes: [{ field: "smb_message_echoes", value: { message_echoes: [{ to: "886911" }] } }] }],
        }),
      )
      const outcomes = yield* h.run(yield* messages(text("m2", "886911", "Thanks Alex!")))
      expect(outcomes).toEqual(["guide_active"])
      expect(h.sent).toHaveLength(0)
    }),
  )

  it.effect("ignores reactions and nudges voice notes", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "x" }))
      const outcomes = yield* h.run(
        yield* messages(
          { id: "r1", from: "886922", type: "reaction", reaction: { emoji: "❤️" } },
          { id: "a1", from: "886922", type: "audio", audio: {} },
        ),
      )
      expect(outcomes).toEqual(["ignored_reaction", "voice_note"])
      expect(h.sent).toHaveLength(1)
      expect(h.sent[0]?.text).toMatch(/voice message/)
    }),
  )

  it.effect("says nothing when the model fails", () =>
    Effect.gen(function* () {
      const h = makeHarness(() => Effect.fail(new AssistantError({ reason: "ModelCall", cause: "limit" })))
      const outcomes = yield* h.run(yield* messages(text("m3", "886933", "hello?")))
      expect(outcomes).toEqual(["model_failed"])
      expect(h.sent).toHaveLength(0)
    }),
  )

  it.effect("keeps handling other messages when sending fails", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "x" }))
      h.failSendsFromNowOn()
      const outcomes = yield* h.run(
        yield* messages(text("m4", "886944", "q1"), text("m5", "886955", "q2")),
      )
      expect(outcomes).toEqual(["failed", "failed"])
    }),
  )
})

// ---------- Model output parsing ----------

describe("assistant", () => {
  const decide = (raw: unknown) => makeAssistant(() => Effect.succeed(raw)).decide([], "hi")

  it.effect("accepts the classic { response } shape, even wrapped in a code fence", () =>
    Effect.gen(function* () {
      const result = yield* decide({ response: '```json\n{"category":"chitchat","reply":"Hi!"}\n```' })
      expect(result).toEqual({ category: "chitchat", reply: "Hi!" })
    }),
  )

  it.effect("accepts the OpenAI-style { choices } shape", () =>
    Effect.gen(function* () {
      const result = yield* decide({
        choices: [{ message: { content: '{"category":"needs_guide","reply":"Alex will reply soon."}' } }],
      })
      expect(result.category).toBe("needs_guide")
    }),
  )

  it.effect("rejects unknown categories", () =>
    Effect.gen(function* () {
      const error = yield* decide({ response: '{"category":"spam","reply":"x"}' }).pipe(Effect.flip)
      expect(error.reason).toBe("BadResponse")
    }),
  )

  it("extracts the outermost JSON object", () => {
    expect(extractJsonObject('Sure! {"a":{"b":1}} done')).toBe('{"a":{"b":1}}')
  })
})

// ---------- Webhook signature ----------

describe("signature", () => {
  const secret = Redacted.make("appsecret")
  const body = '{"entry":[]}'

  const sign = async (value: string): Promise<string> => {
    const encoder = new TextEncoder()
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode("appsecret"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(value))
    return `sha256=${Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("")}`
  }

  it.effect("accepts Meta's signature and rejects forgeries", () =>
    Effect.gen(function* () {
      const header = yield* Effect.promise(() => sign(body))
      expect(yield* isValidSignature(secret, body, header)).toBe(true)
      expect(yield* isValidSignature(secret, `${body} `, header)).toBe(false)
      expect(yield* isValidSignature(secret, body, "sha256=00")).toBe(false)
      expect(yield* isValidSignature(secret, body, undefined)).toBe(false)
    }),
  )
})
