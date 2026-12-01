import { and, desc, eq, isNotNull, lt, notInArray, sql } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import * as Effect from "effect/Effect"
import type { ChatState, PendingMessage, Turn } from "../domain/ChatState.ts"
import { emptyChatState } from "../domain/ChatState.ts"
import { StoreError } from "../domain/Errors.ts"
import { asChatId, asMessageId, type ChatId, channelOf } from "../domain/Chat.ts"
import type { ChatStoreShape } from "../services/ChatStore.ts"
import * as schema from "./schema.ts"

/** Any async Drizzle SQLite database with our schema: D1 in production, SQLite in tests. */
export type Db = BaseSQLiteDatabase<"async", unknown, typeof schema>

/** How many processed message IDs to keep per chat for de-duplication. */
const REMEMBERED_MESSAGE_IDS = 30

/** Meta retries for a few days at most; older processed IDs are deleted. */
const PROCESSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const toPendingMessage = (row: typeof schema.pendingMessages.$inferSelect): PendingMessage => {
  const item: PendingMessage = {
    id: asMessageId(row.messageId),
    text: row.text,
    receivedAt: row.receivedAt,
    category: row.category,
    reply: row.reply,
  }
  return Object.assign(
    item,
    row.reaction === null ? {} : { reaction: row.reaction },
    row.replyToken === null ? {} : { replyToken: row.replyToken },
    row.readToken === null ? {} : { readToken: row.readToken },
  )
}

const query = <A>(run: () => Promise<A>): Effect.Effect<A, StoreError> =>
  Effect.tryPromise({ try: run, catch: (cause) => new StoreError({ cause }) })

/**
 * The chat store on top of the database. Reads assemble a ChatState from the tables;
 * writes persist the contact row, the waiting messages, and only what is new
 * (`newTurns`, `newMessageIds`), so history is appended, never rewritten.
 */
export const makeDbChatStore = (db: Db, options: { readonly historyTurns: number }): ChatStoreShape => ({
  get: (chat) =>
    query(async (): Promise<ChatState> => {
      const contact = await db.select().from(schema.contacts).where(eq(schema.contacts.chatId, chat)).get()
      if (contact === undefined) return emptyChatState
      const [recent, seen, pending] = await Promise.all([
        db
          .select({ role: schema.messages.role, text: schema.messages.text })
          .from(schema.messages)
          .where(eq(schema.messages.chatId, chat))
          .orderBy(desc(schema.messages.id))
          .limit(options.historyTurns)
          .all(),
        db
          .select({ id: schema.processedMessages.messageId })
          .from(schema.processedMessages)
          .where(eq(schema.processedMessages.chatId, chat))
          .orderBy(desc(schema.processedMessages.createdAt))
          .limit(REMEMBERED_MESSAGE_IDS)
          .all(),
        db
          .select()
          .from(schema.pendingMessages)
          .where(eq(schema.pendingMessages.chatId, chat))
          .orderBy(schema.pendingMessages.receivedAt)
          .all(),
      ])
      return {
        ...emptyChatState,
        history: recent.toReversed().map((row): Turn => ({ role: row.role, text: row.text })),
        recentMessageIds: seen.map((row) => asMessageId(row.id)),
        chitchatRepliedAt: contact.chitchatRepliedAt,
        guideRepliedAt: contact.guideRepliedAt,
        replyAt: contact.replyAt,
        contact: contact.status,
        name: contact.name,
        lastMessageAt: contact.lastMessageAt,
        pending: pending.map(toPendingMessage),
      }
    }),

  set: (chat: ChatId, state: ChatState) =>
    query(async () => {
      const row = {
        status: state.contact ?? "none",
        guideRepliedAt: state.guideRepliedAt,
        chitchatRepliedAt: state.chitchatRepliedAt,
        replyAt: state.replyAt,
        name: state.name,
        lastMessageAt: state.lastMessageAt,
      }
      await db
        .insert(schema.contacts)
        .values({ chatId: chat, channel: channelOf(chat), ...row })
        .onConflictDoUpdate({ target: schema.contacts.chatId, set: row })
        .run()

      if (state.newTurns.length > 0) {
        await db
          .insert(schema.messages)
          .values(state.newTurns.map((turn) => ({ chatId: chat, role: turn.role, text: turn.text })))
          .run()
      }
      if (state.newMessageIds.length > 0) {
        await db
          .insert(schema.processedMessages)
          .values(state.newMessageIds.map((messageId) => ({ messageId, chatId: chat })))
          .onConflictDoNothing()
          .run()
        await db
          .delete(schema.processedMessages)
          .where(
            and(
              eq(schema.processedMessages.chatId, chat),
              lt(schema.processedMessages.createdAt, sql`(unixepoch() * 1000 - ${PROCESSED_RETENTION_MS})`),
            ),
          )
          .run()
      }

      // The waiting messages are replaced as a set: keep the current ones, drop the rest.
      const keep = state.pending.map((item) => item.id)
      await db
        .delete(schema.pendingMessages)
        .where(
          keep.length === 0
            ? eq(schema.pendingMessages.chatId, chat)
            : and(eq(schema.pendingMessages.chatId, chat), notInArray(schema.pendingMessages.messageId, keep)),
        )
        .run()
      if (state.pending.length > 0) {
        await db
          .insert(schema.pendingMessages)
          .values(
            state.pending.map((item) => ({
              messageId: item.id,
              chatId: chat,
              text: item.text,
              receivedAt: item.receivedAt,
              category: item.category,
              reply: item.reply,
              reaction: item.reaction ?? null,
              replyToken: item.replyToken ?? null,
              readToken: item.readToken ?? null,
            })),
          )
          .onConflictDoNothing()
          .run()
      }
    }),

  recent: (limit) =>
    query(async () => {
      const rows = await db
        .select({ chat: schema.contacts.chatId, name: schema.contacts.name, contact: schema.contacts.status })
        .from(schema.contacts)
        .where(isNotNull(schema.contacts.lastMessageAt))
        .orderBy(desc(schema.contacts.lastMessageAt))
        .limit(limit)
        .all()
      return rows.map((row) => ({ chat: asChatId(row.chat), name: row.name, contact: row.contact }))
    }),
})
