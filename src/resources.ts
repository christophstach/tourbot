import * as Cloudflare from "@alchemy.run/cloudflare"

/**
 * The database (Cloudflare D1, free: 5 GB, 100,000 row writes/day). Schema in src/db/schema.ts;
 * the migrations in ./drizzle (made with `pnpm db:generate`) are applied on every `pnpm deploy`.
 */
export const BotDb = Cloudflare.D1.Database("BotDb", { migrations: "./drizzle" })

/**
 * The chat model, on Cloudflare Workers AI (free: 10,000 neurons/day).
 * One reply costs roughly 10 neurons, so about 1,000 messages a day stay free.
 * Swap the ID here to try another model from the Workers AI catalog.
 */
export const MODEL = "@cf/google/gemma-4-26b-a4b-it"
