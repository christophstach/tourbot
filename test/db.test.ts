import { describe, expect, it } from "@effect/vitest"
import { eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as schema from "../src/db/schema.ts"
import { makeDbChatStore } from "../src/db/store.ts"
import { emptyChatState } from "../src/domain/ChatState.ts"
import { MessageId, WaId } from "../src/domain/WhatsApp.ts"
import { makeTestDb } from "./db.ts"

const waId = Schema.decodeSync(WaId)("886900")
const messageId = Schema.decodeSync(MessageId)

const item = (id: string) => ({
  id: messageId(id),
  text: id,
  receivedAt: 1,
  category: "tour_question" as const,
  reply: "x",
})

describe("database store", () => {
  it.effect("starts empty and round-trips the chat state", () =>
    Effect.gen(function* () {
      const { db } = makeTestDb()
      const store = makeDbChatStore(db, { historyTurns: 6 })
      expect(yield* store.get(waId)).toEqual(emptyChatState)

      yield* store.set(waId, {
        ...emptyChatState,
        contact: "allowed",
        guideRepliedAt: 10,
        chitchatRepliedAt: 20,
        replyAt: 30,
        newTurns: [{ role: "customer", text: "Hi" }],
        newMessageIds: [messageId("m1")],
        pending: [
          { id: messageId("m1"), text: "Hi", receivedAt: 5, category: "chitchat", reply: "Hello!", reaction: "❤️" },
        ],
      })
      const state = yield* store.get(waId)
      expect(state).toMatchObject({
        contact: "allowed",
        guideRepliedAt: 10,
        chitchatRepliedAt: 20,
        replyAt: 30,
        history: [{ role: "customer", text: "Hi" }],
        recentMessageIds: ["m1"],
        pending: [{ id: "m1", text: "Hi", receivedAt: 5, category: "chitchat", reply: "Hello!", reaction: "❤️" }],
        newTurns: [],
        newMessageIds: [],
      })
    }),
  )

  it.effect("appends history and returns only the latest turns, oldest first", () =>
    Effect.gen(function* () {
      const { db } = makeTestDb()
      const store = makeDbChatStore(db, { historyTurns: 3 })
      for (const n of [1, 2, 3, 4, 5]) {
        yield* store.set(waId, { ...emptyChatState, newTurns: [{ role: "customer", text: `t${n}` }] })
      }
      expect((yield* store.get(waId)).history.map((turn) => turn.text)).toEqual(["t3", "t4", "t5"])
      const all = yield* Effect.promise(() => db.select().from(schema.messages).all())
      expect(all).toHaveLength(5)
    }),
  )

  it.effect("replaces the waiting messages as a set", () =>
    Effect.gen(function* () {
      const { db } = makeTestDb()
      const store = makeDbChatStore(db, { historyTurns: 6 })
      yield* store.set(waId, { ...emptyChatState, pending: [item("a"), item("b")] })
      yield* store.set(waId, { ...emptyChatState, pending: [item("b"), item("c")] })
      expect((yield* store.get(waId)).pending.map((p) => p.id)).toEqual(["b", "c"])
      yield* store.set(waId, { ...emptyChatState, pending: [] })
      expect((yield* store.get(waId)).pending).toEqual([])
    }),
  )

  it.effect("keeps trips, itinerary days and members linked to contacts", () =>
    Effect.gen(function* () {
      const { db } = makeTestDb()
      yield* makeDbChatStore(db, { historyTurns: 6 }).set(waId, emptyChatState)
      yield* Effect.promise(async () => {
        const trip = await db
          .insert(schema.trips)
          .values({ name: "Japan Classic", startsOn: "2026-12-03", endsOn: "2026-12-12", timeZone: "Asia/Tokyo" })
          .returning()
          .get()
        await db
          .insert(schema.itineraryDays)
          .values({ tripId: trip.id, date: "2026-12-03", program: "Arrival in Tokyo" })
          .run()
        await db.insert(schema.tripMembers).values({ tripId: trip.id, waId }).run()
      })
      const members = yield* Effect.promise(() =>
        db.select().from(schema.tripMembers).where(eq(schema.tripMembers.waId, waId)).all(),
      )
      expect(members).toHaveLength(1)
    }),
  )
})
