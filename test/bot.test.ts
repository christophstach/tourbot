import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import {
  BotSettings,
  receiveContactCommand,
  receiveGuideEcho,
  receiveMessage,
  safely,
  sendDueReply,
  webhookItems,
} from "../src/bot.ts"
import type { Decision } from "../src/domain/Decision.ts"
import { AssistantError, WhatsAppError } from "../src/domain/Errors.ts"
import { decodeWebhookPayload, type IncomingMessage, WaId } from "../src/domain/WhatsApp.ts"
import { parseContactCommand } from "../src/contacts.ts"
import { isQuietTime, localMinuteOfDay, outsideQuietHours } from "../src/schedule.ts"
import { Assistant, extractJsonObject, makeAssistant } from "../src/services/Assistant.ts"
import { makeDbChatStore } from "../src/db/store.ts"
import { ChatStore } from "../src/services/ChatStore.ts"
import { Timer } from "../src/services/Timer.ts"
import { WhatsApp } from "../src/services/WhatsApp.ts"
import { isValidSignature } from "../src/signature.ts"
import { makeTestDb } from "./db.ts"
import { SETTINGS, type Settings } from "../src/tourInfo.ts"

// ---------- Test doubles ----------

const MIN = 60_000
const waId = Schema.decodeSync(WaId)

/** Default settings for tests: no quiet hours, so the clock (which starts at 0) doesn't matter. */
const testSettings: Settings = {
  ...SETTINGS,
  quietHours: { ...SETTINGS.quietHours, enabled: false },
  contacts: { ...SETTINGS.contacts, mode: "ignore_list" },
}

const makeHarness = (
  decide: (message: string) => Effect.Effect<Decision, AssistantError>,
  settings: Settings = testSettings,
) => {
  const sent: Array<{ readonly to: string; readonly text: string }> = []
  const typing: Array<string> = []
  const reacted: Array<{ readonly to: string; readonly messageId: string; readonly emoji: string }> = []
  const read: Array<string> = []
  const wakeUps: Array<number> = []
  const decided: Array<string> = []
  let failSends = false
  const { db } = makeTestDb()

  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(WhatsApp, {
        sendText: (to, text) =>
          failSends
            ? Effect.fail(new WhatsAppError({ status: 500, cause: "boom" }))
            : Effect.sync(() => void sent.push({ to, text })),
        markRead: (id) => Effect.sync(() => void read.push(id)),
        showTyping: (id) => Effect.sync(() => void typing.push(id)),
        react: (to, messageId, emoji) => Effect.sync(() => void reacted.push({ to, messageId, emoji })),
      }),
      Effect.provideService(Assistant, {
        decide: (_history, message) => Effect.suspend(() => (decided.push(message), decide(message))),
      }),
      Effect.provideService(ChatStore, makeDbChatStore(db, { historyTurns: settings.historyTurns })),
      Effect.provideService(Timer, {
        wakeAt: (at) => Effect.sync(() => void wakeUps.push(at)),
        pause: () => Effect.void,
      }),
      Effect.provideService(BotSettings, settings),
    )

  return {
    sent,
    typing,
    reacted,
    read,
    wakeUps,
    decided,
    receive: (message: IncomingMessage) => provide(safely(receiveMessage(message))),
    fire: (chat: string) => provide(safely(sendDueReply(waId(chat)))),
    echo: (chat: string) => provide(safely(receiveGuideEcho(waId(chat)))),
    command: (chat: string, action: "ignore" | "allow" | "reset" | "status", admin: string) =>
      provide(safely(receiveContactCommand(waId(chat), action, waId(admin)))),
    failSendsFromNowOn: () => {
      failSends = true
    },
  }
}

/** Builds a message the same way production does: from raw JSON through the Schema. */
const incoming = (json: Record<string, unknown>): Effect.Effect<IncomingMessage> =>
  decodeWebhookPayload(
    JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { messages: [json] } }] }] }),
  ).pipe(
    Effect.orDie,
    Effect.map((payload) => {
      const item = webhookItems(payload)[0]
      if (item?._tag !== "Message") throw new Error("expected a message")
      return item.message
    }),
  )

const text = (id: string, from: string, body: string) => incoming({ id, from, type: "text", text: { body } })

const reply = (decision: Decision) => () => Effect.succeed(decision)

const fireOne = (h: ReturnType<typeof makeHarness>, id: string, body: string) =>
  Effect.gen(function* () {
    yield* h.receive(yield* text(id, "886900", body))
    yield* TestClock.setTime(h.wakeUps.at(-1) ?? 0)
    return yield* h.fire("886900")
  })

// ---------- Bot behaviour ----------

describe("delayed replies", () => {
  it.effect("waits within the configured range, then shows typing and answers", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "Exit 2 at 9:00 😊" }))
      expect(yield* h.receive(yield* text("m1", "886900", "Where do we meet?"))).toBe("scheduled")
      expect(h.sent).toHaveLength(0)
      const at = h.wakeUps[0] ?? 0
      expect(at).toBeGreaterThanOrEqual(2 * MIN)
      expect(at).toBeLessThanOrEqual(8 * MIN)

      yield* TestClock.setTime(at)
      expect(yield* h.fire("886900")).toBe("tour_question")
      expect(h.typing).toEqual(["m1"])
      expect(h.sent).toEqual([{ to: "886900", text: "Exit 2 at 9:00 😊" }])
    }),
  )

  it.effect("goes back to sleep when woken too early", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "Lovely!" }))
      yield* h.receive(yield* text("m1", "886900", "Look at this view"))
      expect(yield* h.fire("886900")).toBe("not_due")
      expect(h.sent).toHaveLength(0)
    }),
  )

  it.effect("answers several messages in a row with one reply", () =>
    Effect.gen(function* () {
      const h = makeHarness((message) =>
        Effect.succeed<Decision>(
          message.includes("\n")
            ? { category: "tour_question", reply: "combined" }
            : { category: "chitchat", reply: "single" },
        ),
      )
      yield* h.receive(yield* text("m1", "886900", "Hi!"))
      yield* h.receive(yield* text("m2", "886900", "What time tomorrow?"))
      yield* TestClock.setTime(Math.max(...h.wakeUps))
      expect(yield* h.fire("886900")).toBe("tour_question")
      expect(h.decided.at(-1)).toBe("Hi!\nWhat time tomorrow?")
      expect(h.sent).toEqual([{ to: "886900", text: "combined" }])
      expect(h.typing).toEqual(["m2"])
    }),
  )

  it.effect("a more urgent message pulls the reply forward", () =>
    Effect.gen(function* () {
      const settings: Settings = {
        ...testSettings,
        replyDelayMinutes: {
          chitchat: { min: 40, max: 40 },
          tour_question: { min: 5, max: 5 },
          needs_guide: { min: 5, max: 5 },
        },
      }
      const h = makeHarness(
        (message) =>
          Effect.succeed<Decision>(
            message.startsWith("Photo")
              ? { category: "chitchat", reply: "x" }
              : { category: "tour_question", reply: "y" },
          ),
        settings,
      )
      yield* h.receive(yield* text("m1", "886900", "Photo from yesterday"))
      expect(h.wakeUps).toEqual([40 * MIN])
      yield* h.receive(yield* text("m2", "886900", "When do we leave?"))
      expect(h.wakeUps.at(-1)).toBe(5 * MIN)
    }),
  )

  it.effect("answers emergencies immediately", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "emergency", reply: "Please call 112 now. I'll call you right away." }))
      expect(yield* h.receive(yield* text("m1", "886900", "My husband collapsed"))).toBe("emergency")
      expect(h.sent).toHaveLength(1)
      expect(h.wakeUps).toHaveLength(0)
    }),
  )

  it.effect("drops the waiting reply when the guide answers personally", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "should not be sent" }))
      yield* h.receive(yield* text("m1", "886900", "Where is the bus?"))
      yield* TestClock.adjust(MIN)
      yield* h.echo("886900")
      yield* TestClock.setTime(h.wakeUps[0] ?? 0)
      expect(yield* h.fire("886900")).toBe("nothing_pending")
      expect(h.sent).toHaveLength(0)
    }),
  )

  it.effect("stays quiet for new messages after the guide replies personally", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "should not be sent" }))
      yield* h.echo("886911")
      expect(yield* h.receive(yield* text("m2", "886911", "Thanks!"))).toBe("guide_active")
      expect(h.wakeUps).toHaveLength(0)
    }),
  )

  it.effect("sends only one chit-chat reply within the cooldown", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "What a lovely photo! 😊" }), {
        ...testSettings,
        reactions: { ...testSettings.reactions, enabled: false },
      })
      yield* h.receive(yield* incoming({ id: "p1", from: "886900", type: "image", image: { caption: "Sunset" } }))
      yield* TestClock.setTime(h.wakeUps.at(-1) ?? 0)
      expect(yield* h.fire("886900")).toBe("chitchat")
      yield* h.receive(yield* text("p2", "886900", "and here's my cat"))
      yield* TestClock.setTime(h.wakeUps.at(-1) ?? 0)
      expect(yield* h.fire("886900")).toBe("chitchat_silent")
      expect(h.sent).toHaveLength(1)
    }),
  )

  it.effect("reacts with the matching emoji and also texts, like the guide", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "What a view!", reaction: "❤️" }))
      expect(yield* fireOne(h, "c1", "Photo of the lake")).toBe("chitchat")
      expect(h.reacted).toEqual([{ to: "886900", messageId: "c1", emoji: "❤️" }])
      expect(h.sent.map((m) => m.text)).toEqual(["What a view!"])
    }),
  )

  it.effect("only reacts 👍 to acknowledgments, without text", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "See you!", reaction: "👍" }))
      expect(yield* fireOne(h, "a1", "ok, see you tomorrow")).toBe("reacted")
      expect(h.reacted.map((r) => r.emoji)).toEqual(["👍"])
      expect(h.sent).toHaveLength(0)
    }),
  )

  it.effect("ignores emojis that match no rule", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "Nice!", reaction: "🦄" }))
      yield* fireOne(h, "c1", "look at this")
      expect(h.reacted).toHaveLength(0)
      expect(h.sent).toHaveLength(1)
    }),
  )

  it.effect("never reacts to serious messages, whatever the model says", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "needs_guide", reply: "I'll get back to you soon.", reaction: "🙏" }))
      expect(yield* fireOne(h, "n1", "I want a refund")).toBe("needs_guide")
      expect(h.reacted).toHaveLength(0)
    }),
  )

  it.effect("reacts at most once per round of messages", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "Haha!", reaction: "😂" }))
      yield* h.receive(yield* text("j1", "886900", "Our driver sang the whole way"))
      yield* h.receive(yield* text("j2", "886900", "even in the tunnel 😂"))
      yield* TestClock.setTime(Math.max(...h.wakeUps))
      yield* h.fire("886900")
      expect(h.reacted).toEqual([{ to: "886900", messageId: "j2", emoji: "😂" }])
    }),
  )

  it.effect("in a mixed round, reacts once on the most personal message and texts once", () =>
    Effect.gen(function* () {
      const h = makeHarness((message) =>
        Effect.succeed<Decision>(
          message.includes("\n")
            ? { category: "chitchat", reply: "Thank you, what a lovely photo and story!", reaction: "🙏" }
            : message.startsWith("Thank")
              ? { category: "chitchat", reply: "x", reaction: "🙏" }
              : message.startsWith("[Customer sent a photo]")
                ? { category: "chitchat", reply: "x", reaction: "❤️" }
                : { category: "chitchat", reply: "x", reaction: "😂" },
        ),
      )
      yield* h.receive(yield* text("t1", "886900", "Thank you for the great tour!"))
      yield* h.receive(yield* text("s1", "886900", "The monkey stole my hat 😂"))
      yield* h.receive(yield* incoming({ id: "p1", from: "886900", type: "image", image: {} }))
      yield* TestClock.setTime(Math.max(...h.wakeUps))
      yield* h.fire("886900")
      expect(h.reacted).toEqual([{ to: "886900", messageId: "p1", emoji: "❤️" }])
      expect(h.sent.map((m) => m.text)).toEqual(["Thank you, what a lovely photo and story!"])
    }),
  )

  it.effect("can be switched off", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "chitchat", reply: "Thanks!", reaction: "🙏" }), {
        ...testSettings,
        reactions: { ...testSettings.reactions, enabled: false },
      })
      yield* fireOne(h, "t1", "Thank you so much!")
      expect(h.reacted).toHaveLength(0)
      expect(h.sent).toHaveLength(1)
    }),
  )

  it.effect("ignores duplicate deliveries and reactions", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "x" }))
      yield* h.receive(yield* text("m1", "886900", "hi"))
      expect(yield* h.receive(yield* text("m1", "886900", "hi"))).toBe("duplicate")
      expect(
        yield* h.receive(yield* incoming({ id: "r1", from: "886900", type: "reaction", reaction: { emoji: "❤️" } })),
      ).toBe("ignored_reaction")
      expect(h.wakeUps).toHaveLength(1)
    }),
  )

  it.effect("answers a voice note with the fixed text, without the model", () =>
    Effect.gen(function* () {
      const h = makeHarness(() => Effect.fail(new AssistantError({ reason: "ModelCall", cause: "unused" })))
      yield* h.receive(yield* incoming({ id: "a1", from: "886922", type: "audio", audio: {} }))
      yield* TestClock.setTime(h.wakeUps[0] ?? 0)
      expect(yield* h.fire("886922")).toBe("needs_guide")
      expect(h.sent[0]?.text).toMatch(/voice message/)
      expect(h.decided).toHaveLength(0)
    }),
  )

  it.effect("says nothing when the model fails", () =>
    Effect.gen(function* () {
      const h = makeHarness(() => Effect.fail(new AssistantError({ reason: "ModelCall", cause: "limit" })))
      expect(yield* h.receive(yield* text("m3", "886933", "hello?"))).toBe("model_failed")
      expect(h.wakeUps).toHaveLength(0)
    }),
  )

  it.effect("only marks read, without typing, when the indicator is off", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "x" }), {
        ...testSettings,
        typingIndicator: false,
      })
      yield* h.receive(yield* text("m1", "886900", "q"))
      yield* TestClock.setTime(h.wakeUps[0] ?? 0)
      yield* h.fire("886900")
      expect(h.typing).toHaveLength(0)
      expect(h.read).toEqual(["m1"])
    }),
  )

  it.effect("reports a failed send instead of crashing", () =>
    Effect.gen(function* () {
      const h = makeHarness(reply({ category: "tour_question", reply: "x" }))
      yield* h.receive(yield* text("m4", "886944", "q1"))
      h.failSendsFromNowOn()
      yield* TestClock.setTime(h.wakeUps[0] ?? 0)
      expect(yield* h.fire("886944")).toBe("failed")
    }),
  )

  it.effect("moves replies out of quiet hours", () =>
    Effect.gen(function* () {
      // The test clock starts at 1970-01-01 00:00 UTC, inside 23:00–07:00 UTC.
      const settings: Settings = {
        ...testSettings,
        quietHours: { enabled: true, start: "23:00", end: "07:00", timeZone: "UTC", spreadMinutes: 30 },
      }
      const h = makeHarness(reply({ category: "tour_question", reply: "x" }), settings)
      yield* h.receive(yield* text("m1", "886900", "q"))
      const at = h.wakeUps[0] ?? 0
      expect(at).toBeGreaterThanOrEqual(7 * 60 * MIN)
      expect(at).toBeLessThan(7 * 60 * MIN + 30 * MIN)
    }),
  )
})

const withContacts = (contacts: Partial<Settings["contacts"]>): Settings => ({
  ...testSettings,
  contacts: { ...testSettings.contacts, ...contacts },
})

describe("private number", () => {
  const answer = reply({ category: "tour_question", reply: "x" })

  it.effect("never answers numbers on the ignore list", () =>
    Effect.gen(function* () {
      const h = makeHarness(answer, withContacts({ ignore: ["+49 151 1111111"] }))
      expect(yield* h.receive(yield* text("m1", "491511111111", "Hi son, dinner on Sunday?"))).toBe("ignored_contact")
      expect(h.wakeUps).toHaveLength(0)
      expect(h.read).toHaveLength(0)
    }),
  )

  it.effect("in allow_list mode, answers only allowed numbers", () =>
    Effect.gen(function* () {
      const h = makeHarness(answer, withContacts({ mode: "allow_list", allow: ["+1 626 555 0101"] }))
      expect(yield* h.receive(yield* text("m1", "491512222222", "hey!"))).toBe("ignored_contact")
      expect(yield* h.receive(yield* text("m2", "16265550101", "Where do we meet?"))).toBe("scheduled")
    }),
  )

  it.effect("commands from the admin number mark chats at once and confirm", () =>
    Effect.gen(function* () {
      const h = makeHarness(answer, withContacts({ mode: "allow_list", adminNumbers: ["+886 900 000 000"] }))
      expect(yield* h.command("16265550101", "allow", "886900000000")).toBe("contact_command")
      expect(h.sent.at(-1)?.to).toBe("886900000000")
      expect(h.sent.at(-1)?.text).toContain("ANSWERS")
      expect(yield* h.receive(yield* text("m1", "16265550101", "Where do we meet?"))).toBe("scheduled")

      yield* h.command("16265550101", "ignore", "886900000000")
      expect(h.sent.at(-1)?.text).toContain("QUIET")
      // The reply that was waiting is dropped too.
      yield* TestClock.setTime(h.wakeUps[0] ?? 0)
      expect(yield* h.fire("16265550101")).toBe("nothing_pending")
      expect(yield* h.receive(yield* text("m2", "16265550101", "hello?"))).toBe("ignored_contact")
    }),
  )

  it.effect("routes admin messages to commands, never to the AI", () =>
    Effect.gen(function* () {
      const settings = withContacts({ adminNumbers: ["+886 900 000 000"] })
      const payload = yield* decodeWebhookPayload(
        JSON.stringify({
          entry: [
            {
              changes: [
                {
                  field: "messages",
                  value: {
                    messages: [
                      { id: "a1", from: "886900000000", type: "text", text: { body: "ignore +49 151 1111111" } },
                      { id: "a2", from: "886900000000", type: "text", text: { body: "hi bot" } },
                      { id: "c1", from: "16265550101", type: "text", text: { body: "hello" } },
                    ],
                  },
                },
              ],
            },
          ],
        }),
      ).pipe(Effect.orDie)
      expect(webhookItems(payload, settings).map((item) => [item._tag, item.chat])).toEqual([
        ["ContactCommand", "491511111111"],
        ["ContactHelp", "886900000000"],
        ["Message", "16265550101"],
      ])
    }),
  )

  it("parses commands loosely", () => {
    expect(parseContactCommand("Ignore +49 (151) 111-1111")).toEqual({
      _tag: "Contact",
      action: "ignore",
      number: "491511111111",
    })
    expect(parseContactCommand("allow 00886912345678")).toEqual({
      _tag: "Contact",
      action: "allow",
      number: "886912345678",
    })
    expect(parseContactCommand("hello")).toEqual({ _tag: "Help" })
  })
})

describe("quiet hours", () => {
  const quiet = { enabled: true, start: "23:00", end: "07:00", timeZone: "Asia/Tokyo", spreadMinutes: 0 }
  // 2026-12-01 15:30 UTC is 00:30 in Tokyo.
  const tokyoNight = Date.UTC(2026, 11, 1, 15, 30)

  it("uses the configured time zone", () => {
    expect(localMinuteOfDay(tokyoNight, "Asia/Tokyo")).toBe(30)
    expect(isQuietTime(tokyoNight, quiet)).toBe(true)
    expect(isQuietTime(tokyoNight, { ...quiet, timeZone: "Europe/Berlin" })).toBe(false)
  })

  it("moves a night-time reply to the end of the window", () => {
    expect(outsideQuietHours(tokyoNight, quiet, 0)).toBe(Date.UTC(2026, 11, 1, 22, 0))
  })

  it("leaves day-time replies alone and can be switched off", () => {
    const tokyoNoon = Date.UTC(2026, 11, 1, 3, 0)
    expect(outsideQuietHours(tokyoNoon, quiet, 0)).toBe(tokyoNoon)
    expect(outsideQuietHours(tokyoNight, { ...quiet, enabled: false }, 0)).toBe(tokyoNight)
  })
})

// ---------- Model output parsing ----------

const decideFrom = (raw: unknown) => makeAssistant(() => Effect.succeed(raw)).decide([], "hi")

describe("assistant", () => {
  it.effect("accepts the classic { response } shape, even wrapped in a code fence", () =>
    Effect.gen(function* () {
      const result = yield* decideFrom({ response: '```json\n{"category":"chitchat","reply":"Hi!"}\n```' })
      expect(result).toEqual({ category: "chitchat", reply: "Hi!" })
    }),
  )

  it.effect("accepts the OpenAI-style { choices } shape", () =>
    Effect.gen(function* () {
      const result = yield* decideFrom({
        choices: [{ message: { content: '{"category":"needs_guide","reply":"Alex will reply soon."}' } }],
      })
      expect(result.category).toBe("needs_guide")
    }),
  )

  it.effect("rejects unknown categories", () =>
    Effect.gen(function* () {
      const error = yield* decideFrom({ response: '{"category":"spam","reply":"x"}' }).pipe(Effect.flip)
      expect(error.reason).toBe("BadResponse")
    }),
  )

  it("extracts the outermost JSON object", () => {
    expect(extractJsonObject('Sure! {"a":{"b":1}} done')).toBe('{"a":{"b":1}}')
  })
})

// ---------- Webhook signature ----------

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

describe("signature", () => {
  const secret = Redacted.make("appsecret")
  const body = '{"entry":[]}'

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
