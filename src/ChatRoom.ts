import * as Cloudflare from "@alchemy.run/cloudflare"
import type { RuntimeContext } from "alchemy/RuntimeContext"
import * as Config from "effect/Config"
import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import {
  receiveContactCommand,
  receiveGuideEcho,
  receiveMessage,
  safely,
  sendContactHelp,
  sendRecentChats,
  sendDueReply,
} from "./bot.ts"
import type { ContactAction } from "./contacts.ts"
import { drizzle } from "drizzle-orm/d1"
import * as schema from "./db/schema.ts"
import { makeDbChatStore } from "./db/store.ts"
import type { ChatId, InboundMessage } from "./domain/Chat.ts"
import { BotDb, MODEL } from "./resources.ts"
import { Assistant, makeAssistant } from "./services/Assistant.ts"
import { ChatStore, type ChatStoreShape } from "./services/ChatStore.ts"
import { SETTINGS } from "./tourInfo.ts"
import { makeLine } from "./services/Line.ts"
import { makeMessenger, Messenger } from "./services/Messenger.ts"
import { Timer, type TimerShape } from "./services/Timer.ts"
import { makeWhatsApp } from "./services/WhatsApp.ts"

/** The only thing kept in Durable Object storage: whose chat this is, for the alarm. */
const CHAT_KEY = "chat"

/**
 * One Durable Object per customer chat (addressed by the customer's WhatsApp ID).
 * The chat's data lives in the D1 database; this object runs everything for one chat
 * one at a time (so nothing races) and owns the alarm that sends the delayed reply.
 */
export class ChatRoom extends Cloudflare.DurableObject<ChatRoom>()(
  "ChatRoom",
  Effect.gen(function* () {
    // Construction phase: secrets and bindings, shared by every instance.
    // Each channel is optional; a channel without its secrets can't send (and its webhook is off).
    const whatsAppToken = yield* Config.option(Config.Redacted("WHATSAPP_TOKEN")).pipe(Effect.orDie)
    const phoneNumberId = yield* Config.option(Config.String("PHONE_NUMBER_ID")).pipe(Effect.orDie)
    const graphVersion = yield* Config.String("GRAPH_VERSION").pipe(Config.withDefault("v24.0"), Effect.orDie)
    const lineToken = yield* Config.option(Config.Redacted("LINE_CHANNEL_ACCESS_TOKEN")).pipe(Effect.orDie)
    const ai = yield* Cloudflare.Workers.AI()
    const d1 = yield* Cloudflare.D1.QueryDatabase(BotDb)
    const state = yield* Cloudflare.DurableObjectState

    const messenger = makeMessenger({
      whatsApp:
        Option.isSome(whatsAppToken) && Option.isSome(phoneNumberId)
          ? makeWhatsApp({ token: whatsAppToken.value, phoneNumberId: phoneNumberId.value, graphVersion })
          : undefined,
      line: Option.isSome(lineToken) ? makeLine({ channelAccessToken: lineToken.value }) : undefined,
    })

    /** Builds the services on top of the current request's Cloudflare runtime context. */
    const services = Effect.fn(function* (runtime: Context.Context<RuntimeContext>) {
      const local = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) => Effect.provideContext(effect, runtime)
      const assistant = makeAssistant((messages) =>
        local(
          ai.run(MODEL, {
            messages: messages.map(({ role, content }) => ({ role, content })),
            max_tokens: 300,
            temperature: 0.3,
          }),
        ),
      )
      const db = makeDbChatStore(drizzle(yield* local(d1.raw), { schema }), {
        historyTurns: SETTINGS.historyTurns,
      })
      const store: ChatStoreShape = {
        get: db.get,
        recent: db.recent,
        // Remember whose chat this is, so the alarm knows whom to answer.
        set: (chat, chatState) =>
          db.set(chat, chatState).pipe(Effect.andThen(local(state.storage.put(CHAT_KEY, chat)))),
      }
      const timer: TimerShape = {
        wakeAt: (epochMs) => local(state.storage.setAlarm(epochMs)),
        pause: (millis) => Effect.sleep(millis),
      }
      return { assistant, store, timer }
    })

    /** Runs bot logic with services bound to the calling request's runtime context. */
    const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const { assistant, store, timer } = yield* services(yield* Effect.context<RuntimeContext>())
        return yield* effect.pipe(
          Effect.provideService(Messenger, messenger),
          Effect.provideService(Assistant, assistant),
          Effect.provideService(ChatStore, store),
          Effect.provideService(Timer, timer),
        )
      })

    // Runtime phase: this instance's RPC methods and alarm.
    return Effect.succeed({
      receive: (message: InboundMessage) => run(safely(receiveMessage(message))),
      guideEcho: (chat: ChatId) => run(safely(receiveGuideEcho(chat))),
      contactCommand: (chat: ChatId, action: ContactAction, admin: ChatId, replyToken: string | undefined) =>
        run(safely(receiveContactCommand(chat, action, admin, replyToken))),
      contactRecent: (admin: ChatId, replyToken: string | undefined) => run(safely(sendRecentChats(admin, replyToken))),
      contactHelp: (admin: ChatId, replyToken: string | undefined) => run(safely(sendContactHelp(admin, replyToken))),
      alarm: () =>
        Effect.gen(function* () {
          const chat = yield* state.storage.get<ChatId>(CHAT_KEY)
          if (chat === undefined) return
          const outcome = yield* run(safely(sendDueReply(chat)))
          yield* Effect.logInfo("delayed reply", { outcome })
        }),
    })
  }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.Workers.AIBinding, Cloudflare.D1.QueryDatabaseBinding))),
) {}
