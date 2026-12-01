import { readdirSync, readFileSync } from "node:fs"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { drizzle } from "drizzle-orm/sqlite-proxy"
import * as schema from "../src/db/schema.ts"
import type { Db } from "../src/db/store.ts"

const MIGRATIONS = new URL("../drizzle/", import.meta.url)

/**
 * A fresh in-memory SQLite database with the real migrations applied, behind the same
 * Drizzle API the bot uses on D1. Tests run against real SQL, without Cloudflare.
 */
export const makeTestDb = (): { readonly db: Db; readonly sqlite: DatabaseSync } => {
  const sqlite = new DatabaseSync(":memory:")
  sqlite.exec("PRAGMA foreign_keys = ON")
  for (const file of readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()) {
    for (const statement of readFileSync(new URL(file, MIGRATIONS), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim() !== "") sqlite.exec(statement)
    }
  }
  const db = drizzle(
    (sql, params: Array<SQLInputValue>, method) => {
      const statement = sqlite.prepare(sql)
      if (method === "run") {
        statement.run(...params)
        return Promise.resolve({ rows: [] })
      }
      // Drizzle's proxy driver wants rows as arrays of values, in column order.
      const rows = statement.all(...params).map((row) => Object.values(row))
      if (method !== "get") return Promise.resolve({ rows })
      // For "get", Drizzle expects the single row, or undefined when there is none (its type says array).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return Promise.resolve({ rows: rows[0] as unknown[] })
    },
    { schema },
  )
  return { db, sqlite }
}
