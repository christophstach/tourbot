# AGENTS.md

Guide for AI coding agents (and humans) working on **tourbot**: a WhatsApp and LINE auto-reply bot for a tour guide, running for free on Cloudflare Workers. It is written in TypeScript with **Effect** (v4) and deployed with **Alchemy** (infrastructure as Effects). The README is in German and written for the guide; this file is for whoever changes the code.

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
Meta webhook (/webhook) ─┐
LINE webhook (/line)   ──┴► worker.ts ──► ChatRoom (Durable Object, one per customer) ──► D1 (Drizzle)
                           verify HMAC     receive(): dedupe, classify with the LLM, plan reply time, setAlarm
                           split by chat   alarm():   send one reply for all waiting messages
                                           guideEcho(): guide answered personally → pause + drop waiting reply
```

- `alchemy.run.ts`: the stack: D1 database `BotDb` (migrations from `./drizzle` applied on deploy) and the Worker (the Durable Object comes with it).
- `src/worker.ts`: HTTP entry. GET `/webhook` = Meta verification, POST `/webhook` = signature check (`signature.ts`), decode, then forward each item to that chat's Durable Object with `waitUntil`. POST `/line` = LINE webhook (`x-line-signature`, Base64 HMAC with the channel secret), only one-to-one `message` events (`lineMessages` in `src/domain/Line.ts`). Both answer immediately. Each channel is optional: without its secrets its route is a 404.
- `src/ChatRoom.ts`: Durable Object per chat (`getByName(chatId)`). Runs one chat at a time and owns the alarm; DO storage holds only the chat ID (for the alarm). All data is in D1. Binds Workers AI, D1 (`QueryDatabase(BotDb).raw` → `drizzle-orm/d1`) and the WhatsApp/LINE secrets (each optional), builds the Effect services, and runs the logic from `bot.ts`. Storage and AI calls need Alchemy's `RuntimeContext`; `run()` captures it per call and provides it.
- **Channels**: every chat has a `ChatId` (`src/domain/Chat.ts`): WhatsApp = the number's digits, LINE = `"line:" + userId`. `channelOf(chat)` tells them apart. Both webhooks produce the same `InboundMessage { id, chat, input, replyToken?, readToken? }`, and the bot sends only through the `Messenger` service, which routes by channel. Channel differences live in `Messenger` and `SETTINGS.line`, not in `bot.ts` branches.
- `src/bot.ts`: **all behaviour**, pure Effect over services, fully tested:
  - `receiveMessage`: dedupe → guide-takeover check → reactions/unsupported ignored → voice notes get a fixed reply → otherwise the LLM decides `{category, reply}` → `emergency` is sent at once, everything else is added to `pending` and a reply time is planned (random delay per category, bundling gap, quiet hours; LINE chats use `SETTINGS.line` delays so the free reply token is still valid).
  - `sendDueReply`: runs from the alarm. Drops the reply if the guide answered meanwhile; one waiting message reuses its stored decision, several are re-judged together in one LLM call; chit-chat cooldown; at most one emoji reaction per round per `SETTINGS.reactions.rules` (each pending message keeps the model's emoji; the rule listed first wins, see `pickReaction`; a rule with `text: false` means reaction only; `neverOn` categories never get one); shows "typing…" then sends (LINE: reply token if younger than `line.replyTokenSeconds`, else push; a rejected token falls back to push). LINE has no reactions (`messenger.canReact`): the text still goes out, and a reaction-only rule means silence.
  - `receiveGuideEcho`: sets `guideRepliedAt` and clears pending. WhatsApp only: LINE does not report the guide's own replies from the Official Account Manager.
  - `receiveContactCommand` / `sendContactHelp` / `sendRecentChats`: admin commands (`ignore|allow|reset|status <number or line:U…>`, `recent`) from `contacts.adminNumbers` (WhatsApp) or `contacts.adminLineIds` (LINE). Contact commands mark a chat in its own state (`contact`) and run in that chat's DO; `recent` and help run in the admin's DO. Confirmations to a LINE admin use the command's reply token (free).
  - `receiveMessage` also stores the customer's LINE display name once (`messenger.displayName`) and `lastMessageAt`, for the `recent` list.
  - `webhookItems(payload, settings)` (WhatsApp) and `lineItems(messages, settings)` (LINE): split a webhook into per-chat items; admin messages become `ContactCommand`/`ContactRecent`/`ContactHelp` items and never reach the AI.
  - `BotSettings` is a `Context.Reference` defaulting to `SETTINGS`; tests override it.
- `src/contacts.ts`: pure helpers: number normalization, command parsing, `botMayAnswer` (a command mark beats the lists; WhatsApp uses `contacts.mode`, default `allow_list`; LINE uses `contacts.lineMode`, default `ignore_list`, since only customers write to an Official Account).
- `src/schedule.ts`: pure helpers for delays, quiet hours (IANA time zones via `Intl`), typing duration.
- `src/tourInfo.ts`: the guide's tour data (`TOUR_INFO`, `GUIDE_NAME`) and all behaviour settings (`SETTINGS`). This is the main place the guide edits.
- `src/services/`: Effect services, each a `Context.Service` with a `make…` constructor:
  - `Messenger`: what `bot.ts` uses: `canReact`, `acknowledge` (read receipt + typing), `sendText` (with optional LINE reply token), `react`. `makeMessenger({ whatsApp, line })` routes by `channelOf`.
  - `WhatsApp.ts` (`makeWhatsApp`): Cloud API `sendText`, `markRead`, `showTyping`, `react`.
  - `Line.ts` (`makeLine`): Messaging API `reply`, `push`, `showLoading` (5–60 s), `markRead` (needs `markAsReadToken` and "Chat" on in the account's response settings).
  - `Assistant`: the system prompt and LLM call; output is parsed and validated with Schema.
  - `ChatStore`: get/set `ChatState` per chat. Implemented in `src/db/store.ts` over Drizzle (D1 in production, `node:sqlite` via `drizzle-orm/sqlite-proxy` in tests, see `test/db.ts`).
  - `Timer`: `wakeAt` (DO alarm) and `pause` (for "typing…").
- `src/domain/`: Schemas and types: `Chat.ts` (`ChatId`, `MessageId`, `CustomerInput`, `InboundMessage`), WhatsApp and LINE webhook payloads, `Decision` (categories `tour_question`, `chitchat`, `needs_guide`, `emergency`, plus an optional `reaction` emoji), `ChatState` (history, dedupe IDs, cooldown/takeover timestamps, `pending`, `replyAt`), tagged errors.
- `src/resources.ts`: the D1 database resource and the Workers AI model ID.
- `src/db/schema.ts`: Drizzle schema. `src/db/store.ts`: `makeDbChatStore`.

## Database (D1 + Drizzle)

- Tables: `contacts` (one row per chat, keyed by `chat_id`, with `channel`: command status, `guideRepliedAt`, `chitchatRepliedAt`, `replyAt`), `messages` (append-only history; the store returns the last `historyTurns`), `pending_messages` (waiting replies with the model's decision, plus LINE `reply_token`/`read_token`), `processed_messages` (dedupe IDs only, pruned after 30 days), and for the trip feature `trips`, `itinerary_days`, `trip_members`.
- `ChatState` is the per-step view the store assembles. Handlers return an updated copy; history is append-only through `newTurns` (use `withTurns`), dedupe IDs through `newMessageIds`. `pending` is replaced as a set on save.
- Schema change workflow: edit `src/db/schema.ts` → `pnpm db:generate --name <what>` → commit the new file in `drizzle/` → `pnpm deploy` applies it (Alchemy tracks applied migrations in `__alchemy_migrations`). Never edit a migration that was deployed.
- Tests apply the real migrations to an in-memory `node:sqlite` database, so schema and queries are exercised for real. Requires Node 22.5+ (Node 24 is expected anyway).
- Keep writes few: D1's free tier allows 100,000 row writes per day; use multi-row inserts.

## Configuration

- **Secrets** (`.env`, see `.env.example`, never commit `.env`): WhatsApp `WHATSAPP_TOKEN`, `PHONE_NUMBER_ID`, `APP_SECRET`, `VERIFY_TOKEN`, optional `GRAPH_VERSION`; LINE `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`. Each channel is optional (`Config.option`). Read with `effect/Config`; Alchemy binds them as Worker secrets at deploy.
- **Behaviour**: `SETTINGS` in `src/tourInfo.ts` (reply delays per category, bundling gap, quiet hours incl. time zone, typing indicator, takeover and cooldown minutes, history length, `line` delays and reply-token window). Changing it needs a redeploy.
- **Prompt and tone**: `systemPrompt` in `src/services/Assistant.ts`. The bot writes in first person as the guide but must never deny being an automatic assistant when asked directly. Keep that rule. It replies in the customer's language and script (English; Traditional vs Simplified Chinese exactly as the customer writes).

## LINE limits

- No reactions for bots; no webhook for the guide's manual replies (so no human takeover on LINE); groups and rooms are ignored.
- Reply tokens are single-use and short-lived (about a minute); push messages count against the Official Account's monthly quota. Keep LINE delays short.
- Mark-as-read needs `message.markAsReadToken` (not always present) and "Chat" turned on in the Official Account Manager.

## Private numbers (coexistence)

The guide may run the bot on a number that stays in the WhatsApp Business app via Meta's coexistence, possibly a private one. Consequences:

- Every one-to-one chat reaches the webhook, including family and friends. `receiveMessage` checks `botMayAnswer` before anything else; an ignored chat gets no reply, no reaction and no read receipt. Never weaken this check.
- Group chats are not delivered to the Cloud API webhook, so the bot never acts in groups.
- The guide's own messages arrive as `smb_message_echoes` and pause the bot in that chat (`humanTakeoverMinutes`).
- Admin commands come from a _different_ number (`contacts.adminNumbers`); the guide can't message their own business number. On LINE, the guide's personal LINE account (`contacts.adminLineIds`) messages the Official Account instead.

## Conventions

- Effect everywhere: `Effect.fn` for named functions, tagged errors in the error channel, `Redacted` for secrets, branded IDs (`WaId`, `MessageId`), everything external decoded with `effect/Schema`.
- Keep `bot.ts` free of Cloudflare specifics; put platform glue in `ChatRoom.ts` / `worker.ts` and behaviour in `bot.ts` with tests in `test/bot.test.ts`. Use `TestClock` for time and the harness's fake `Timer`.
- Strict TypeScript (`strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`). Import local files with the `.ts` extension.
- Stay inside the free tiers: one model call per incoming message (plus one per bundled reply), no extra paid services.
- **Git**: the owner commits straight to `main`, no pull requests unless asked. Small, descriptive commits.
- Fixed customer-facing text (voice-note reply, admin confirmations) is English; the model answers in the customer's language. The README and messages to the owner are German.
