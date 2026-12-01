# AGENTS.md

Guide for AI coding agents (and humans) working on **tourbot**: a WhatsApp auto-reply bot for a tour guide, running for free on Cloudflare Workers. It is written in TypeScript with **Effect** (v4) and deployed with **Alchemy** (infrastructure as Effects). The README is in German and written for the guide; this file is for whoever changes the code.

## Commands

Use **pnpm** (pinned via `packageManager`). Node 24.11.1+ is expected.

| Command                        | What it does                                                           |
| ------------------------------ | ---------------------------------------------------------------------- |
| `pnpm install`                 | Install; runs `effect-tsgo patch` afterwards                           |
| `pnpm check`                   | Everything below in one go: format check, lint, typecheck, tests       |
| `pnpm test`                    | Vitest via `@effect/vitest` (no accounts or network needed)            |
| `pnpm typecheck`               | `tsc --noEmit` with TypeScript 7 / Effect language-service diagnostics |
| `pnpm lint` / `pnpm lint:fix`  | oxlint, type-aware, warnings are errors                                |
| `pnpm fmt` / `pnpm fmt:check`  | oxfmt                                                                  |
| `pnpm dev`                     | Local dev via Alchemy                                                  |
| `pnpm deploy` / `pnpm destroy` | Deploy or remove the Cloudflare stack                                  |
| `pnpm db:generate --name <x>`  | New Drizzle migration in `./drizzle` from `src/db/schema.ts`           |
| `pnpm db:studio`               | Drizzle Studio                                                         |

Before committing, `pnpm check` must pass; CI (`.github/workflows/check.yml`) runs it on every push and pull request. Versions are pinned and locked in `pnpm-lock.yaml`; Alchemy is a beta, so it is pinned exactly. Upgrade deliberately (`pnpm up`), then run `pnpm check`.

## Architecture

```
Meta webhook ──► worker.ts ──► ChatRoom (Durable Object, one per customer) ──► D1 (Drizzle)
                 verify HMAC     receive(): dedupe, classify with the LLM, plan reply time, setAlarm
                 split by chat   alarm():   send one reply for all waiting messages
                                 guideEcho(): guide answered personally → pause + drop waiting reply
```

- `alchemy.run.ts`: the stack: D1 database `BotDb` (migrations from `./drizzle` applied on deploy) and the Worker (the Durable Object comes with it).
- `src/worker.ts`: HTTP entry. GET `/webhook` = Meta verification, POST `/webhook` = signature check (`signature.ts`), decode, then forward each item to that chat's Durable Object with `waitUntil`. Answers Meta immediately.
- `src/ChatRoom.ts`: Durable Object per chat (`getByName(waId)`). Runs one chat at a time and owns the alarm; DO storage holds only the chat ID (for the alarm). All data is in D1. Binds Workers AI, D1 (`QueryDatabase(BotDb).raw` → `drizzle-orm/d1`) and the WhatsApp secrets, builds the Effect services, and runs the logic from `bot.ts`. Storage and AI calls need Alchemy's `RuntimeContext`; `run()` captures it per call and provides it.
- `src/bot.ts`: **all behaviour**, pure Effect over services, fully tested:
  - `receiveMessage`: dedupe → guide-takeover check → reactions/unsupported ignored → voice notes get a fixed reply → otherwise the LLM decides `{category, reply}` → `emergency` is sent at once, everything else is added to `pending` and a reply time is planned (random delay per category, bundling gap, quiet hours).
  - `sendDueReply`: runs from the alarm. Drops the reply if the guide answered meanwhile; one waiting message reuses its stored decision, several are re-judged together in one LLM call; chit-chat cooldown; at most one emoji reaction per round per `SETTINGS.reactions.rules` (each pending message keeps the model's emoji; the rule listed first wins, see `pickReaction`; a rule with `text: false` means reaction only; `neverOn` categories never get one); shows "typing…" then sends.
  - `receiveGuideEcho`: sets `guideRepliedAt` and clears pending.
  - `receiveContactCommand` / `sendContactHelp`: admin commands (`ignore|allow|reset|status <number>`) mark a chat in its own state (`contact`), then confirm to the admin.
  - `webhookItems(payload, settings)`: splits a webhook into per-chat items; messages from `contacts.adminNumbers` become `ContactCommand`/`ContactHelp` items and never reach the AI.
  - `BotSettings` is a `Context.Reference` defaulting to `SETTINGS`; tests override it.
- `src/contacts.ts`: pure helpers: number normalization, command parsing, `botMayAnswer` (a command mark beats the lists; `allow_list` (default) vs `ignore_list` mode).
- `src/schedule.ts`: pure helpers for delays, quiet hours (IANA time zones via `Intl`), typing duration.
- `src/tourInfo.ts`: the guide's tour data (`TOUR_INFO`, `GUIDE_NAME`) and all behaviour settings (`SETTINGS`). This is the main place the guide edits.
- `src/services/`: Effect services, each a `Context.Service` with a `make…` constructor:
  - `WhatsApp`: Cloud API `sendText`, `markRead`, `showTyping`, `react`.
  - `Assistant`: the system prompt and LLM call; output is parsed and validated with Schema.
  - `ChatStore`: get/set `ChatState` per chat. Implemented in `src/db/store.ts` over Drizzle (D1 in production, `node:sqlite` via `drizzle-orm/sqlite-proxy` in tests, see `test/db.ts`).
  - `Timer`: `wakeAt` (DO alarm) and `pause` (for "typing…").
- `src/domain/`: Schemas and types: webhook payload, `Decision` (categories `tour_question`, `chitchat`, `needs_guide`, `emergency`, plus an optional `reaction` emoji), `ChatState` (history, dedupe IDs, cooldown/takeover timestamps, `pending`, `replyAt`), tagged errors.
- `src/resources.ts`: the D1 database resource and the Workers AI model ID.
- `src/db/schema.ts`: Drizzle schema. `src/db/store.ts`: `makeDbChatStore`.

## Database (D1 + Drizzle)

- Tables: `contacts` (one row per number: command status, `guideRepliedAt`, `chitchatRepliedAt`, `replyAt`), `messages` (append-only history; the store returns the last `historyTurns`), `pending_messages` (waiting replies with the model's decision), `processed_messages` (dedupe IDs only, pruned after 30 days), and for the trip feature `trips`, `itinerary_days`, `trip_members`.
- `ChatState` is the per-step view the store assembles. Handlers return an updated copy; history is append-only through `newTurns` (use `withTurns`), dedupe IDs through `newMessageIds`. `pending` is replaced as a set on save.
- Schema change workflow: edit `src/db/schema.ts` → `pnpm db:generate --name <what>` → commit the new file in `drizzle/` → `pnpm deploy` applies it (Alchemy tracks applied migrations in `__alchemy_migrations`). Never edit a migration that was deployed.
- Tests apply the real migrations to an in-memory `node:sqlite` database, so schema and queries are exercised for real. Requires Node 22.5+ (Node 24 is expected anyway).
- Keep writes few: D1's free tier allows 100,000 row writes per day; use multi-row inserts.

## Configuration

- **Secrets** (`.env`, see `.env.example`, never commit `.env`): `WHATSAPP_TOKEN`, `PHONE_NUMBER_ID`, `APP_SECRET`, `VERIFY_TOKEN`, optional `GRAPH_VERSION`. Read with `effect/Config`; Alchemy binds them as Worker secrets at deploy.
- **Behaviour**: `SETTINGS` in `src/tourInfo.ts` (reply delays per category, bundling gap, quiet hours incl. time zone, typing indicator, takeover and cooldown minutes, history length). Changing it needs a redeploy.
- **Prompt and tone**: `systemPrompt` in `src/services/Assistant.ts`. The bot writes in first person as the guide but must never deny being an automatic assistant when asked directly. Keep that rule.

## Private numbers (coexistence)

The guide may run the bot on a number that stays in the WhatsApp Business app via Meta's coexistence, possibly a private one. Consequences:

- Every one-to-one chat reaches the webhook, including family and friends. `receiveMessage` checks `botMayAnswer` before anything else; an ignored chat gets no reply, no reaction and no read receipt. Never weaken this check.
- Group chats are not delivered to the Cloud API webhook, so the bot never acts in groups.
- The guide's own messages arrive as `smb_message_echoes` and pause the bot in that chat (`humanTakeoverMinutes`).
- Admin commands come from a _different_ number (`contacts.adminNumbers`); the guide can't message their own business number.

## Conventions

- Effect everywhere: `Effect.fn` for named functions, tagged errors in the error channel, `Redacted` for secrets, branded IDs (`WaId`, `MessageId`), everything external decoded with `effect/Schema`.
- Keep `bot.ts` free of Cloudflare specifics; put platform glue in `ChatRoom.ts` / `worker.ts` and behaviour in `bot.ts` with tests in `test/bot.test.ts`. Use `TestClock` for time and the harness's fake `Timer`.
- Strict TypeScript (`strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`). Import local files with the `.ts` extension.
- Stay inside the free tiers: one model call per incoming message (plus one per bundled reply), no extra paid services.
- **Git**: the owner commits straight to `main`, no pull requests unless asked. Small, descriptive commits.
- Customer-facing text is English; the README and messages to the owner are German.
