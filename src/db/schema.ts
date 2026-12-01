import { sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

/**
 * Database schema (Cloudflare D1, SQLite). Change it here, then run `pnpm db:generate`
 * to create a migration in ./drizzle; `pnpm deploy` applies new migrations.
 * Timestamps are epoch milliseconds.
 */

const createdAt = () =>
  integer("created_at")
    .notNull()
    .default(sql`(unixepoch() * 1000)`)

/** Everyone who ever wrote to the bot (WhatsApp or LINE), plus the per-chat bot state. */
export const contacts = sqliteTable("contacts", {
  /** WhatsApp: phone number in international format, digits only. LINE: "line:" plus the LINE user ID. */
  chatId: text("chat_id").primaryKey(),
  channel: text("channel", { enum: ["whatsapp", "line"] })
    .notNull()
    .default("whatsapp"),
  /** Optional name, for the guide's own overview. */
  name: text("name"),
  /** Set by admin commands: "none" follows SETTINGS.contacts, "ignored" never answer, "allowed" always answer. */
  status: text("status", { enum: ["none", "ignored", "allowed"] })
    .notNull()
    .default("none"),
  /** When the guide last wrote in this chat personally (the bot pauses after that). */
  guideRepliedAt: integer("guide_replied_at"),
  /** When the bot last sent a chit-chat text (cooldown). */
  chitchatRepliedAt: integer("chitchat_replied_at"),
  /** When the waiting reply goes out; null when nothing waits. */
  replyAt: integer("reply_at"),
  /** When the customer last wrote. */
  lastMessageAt: integer("last_message_at"),
  createdAt: createdAt(),
})

/** The conversation the model sees as context: customer messages and the bot's replies. */
export const messages = sqliteTable(
  "messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    chatId: text("chat_id")
      .notNull()
      .references(() => contacts.chatId, { onDelete: "cascade" }),
    role: text("role", { enum: ["customer", "bot"] }).notNull(),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("messages_chat_id_idx").on(table.chatId, table.id)],
)

/** Customer messages waiting for their delayed reply, with the model's decision. */
export const pendingMessages = sqliteTable(
  "pending_messages",
  {
    /** WhatsApp or LINE message ID. */
    messageId: text("message_id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => contacts.chatId, { onDelete: "cascade" }),
    text: text("text").notNull(),
    receivedAt: integer("received_at").notNull(),
    category: text("category", { enum: ["tour_question", "chitchat", "needs_guide", "emergency"] }).notNull(),
    reply: text("reply").notNull(),
    reaction: text("reaction"),
    /** LINE only: token for a free reply (valid about a minute) and for the read receipt. */
    replyToken: text("reply_token"),
    readToken: text("read_token"),
  },
  (table) => [index("pending_chat_id_idx").on(table.chatId, table.receivedAt)],
)

/** IDs of handled messages, so duplicate webhook deliveries are ignored. No message text. */
export const processedMessages = sqliteTable(
  "processed_messages",
  {
    messageId: text("message_id").primaryKey(),
    chatId: text("chat_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("processed_chat_id_idx").on(table.chatId, table.createdAt)],
)

// ---------- Trips (for the upcoming trip feature) ----------

/** One group trip the guide leads, e.g. "Japan Classic, 3–12 Dec". */
export const trips = sqliteTable("trips", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  /** ISO dates, e.g. "2026-12-03". */
  startsOn: text("starts_on").notNull(),
  endsOn: text("ends_on").notNull(),
  /** IANA time zone of the destination, used for quiet hours during the trip. */
  timeZone: text("time_zone").notNull(),
  /** Destination country or countries, for emergency numbers. */
  countries: text("countries"),
  /** Anything the bot may use to answer: hotels, rules, what's included. */
  notes: text("notes"),
  createdAt: createdAt(),
})

/** One day of a trip's itinerary. */
export const itineraryDays = sqliteTable(
  "itinerary_days",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    /** Program of the day in plain text. */
    program: text("program").notNull(),
    meetingPoint: text("meeting_point"),
    meetingTime: text("meeting_time"),
    hotel: text("hotel"),
  },
  (table) => [index("itinerary_trip_date_idx").on(table.tripId, table.date)],
)

/** Which customer is on which trip. */
export const tripMembers = sqliteTable(
  "trip_members",
  {
    tripId: integer("trip_id")
      .notNull()
      .references(() => trips.id, { onDelete: "cascade" }),
    chatId: text("chat_id")
      .notNull()
      .references(() => contacts.chatId, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tripId, table.chatId] }),
    index("trip_members_chat_id_idx").on(table.chatId),
  ],
)
