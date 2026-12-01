import * as Cloudflare from "@alchemy.run/cloudflare"
import type { RuntimeContext } from "alchemy/RuntimeContext"
import * as Config from "effect/Config"
import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import {
  receiveContactCommand,
  receiveGuideEcho,
  receiveMessage,
  safely,
  sendContactHelp,
  sendDueReply,
} from "./bot.ts"
import type { ContactAction } from "./contacts.ts"
import { decodeChatStateJson, emptyChatState, encodeChatStateJson } from "./domain/ChatState.ts"
import { StoreError } from "./domain/Errors.ts"
import type { IncomingMessage, WaId } from "./domain/WhatsApp.ts"
import { MODEL } from "./resources.ts"
import { Assistant, makeAssistant } from "./services/Assistant.ts"
import { ChatStore, type ChatStoreShape } from "./services/ChatStore.ts"
import { Timer, type TimerShape } from "./services/Timer.ts"
import { makeWhatsApp, WhatsApp } from "./services/WhatsApp.ts"

const STATE_KEY = "state"
const CHAT_KEY = "chat"

/**
 * One Durable Object per customer chat (addressed by the customer's WhatsApp ID).
 * It owns that chat's state and its alarm, which sends the delayed reply.
 * Everything for one chat runs one at a time here, so nothing races.
 */
export class ChatRoom extends Cloudflare.DurableObject<ChatRoom>()(
  "ChatRoom",
  Effect.gen(function* () {
    // Construction phase: secrets and bindings, shared by every instance.
    // Missing secrets are a deploy mistake, so they fail loudly.
    const whatsAppToken = yield* Config.Redacted("WHATSAPP_TOKEN").pipe(Effect.orDie)
    const phoneNumberId = yield* Config.String("PHONE_NUMBER_ID").pipe(Effect.orDie)
    const graphVersion = yield* Config.String("GRAPH_VERSION").pipe(Config.withDefault("v24.0"), Effect.orDie)
    const ai = yield* Cloudflare.Workers.AI()
    const state = yield* Cloudflare.DurableObjectState

    const whatsApp = makeWhatsApp({ token: whatsAppToken, phoneNumberId, graphVersion })

    /** Builds the services on top of the current request's Cloudflare runtime context. */
    const services = (runtime: Context.Context<RuntimeContext>) => {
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
      const store: ChatStoreShape = {
        get: () =>
          local(state.storage.get<string>(STATE_KEY)).pipe(
            Effect.flatMap((raw) =>
              raw === undefined
                ? Effect.succeed(emptyChatState)
                : // Corrupt or outdated state is dropped instead of breaking the chat.
                  decodeChatStateJson(raw).pipe(Effect.orElseSucceed(() => emptyChatState)),
            ),
          ),
        set: (waId, chatState) =>
          encodeChatStateJson(chatState).pipe(
            Effect.mapError((cause) => new StoreError({ cause })),
            Effect.flatMap((json) => local(state.storage.put({ [STATE_KEY]: json, [CHAT_KEY]: waId }))),
          ),
      }
      const timer: TimerShape = {
        wakeAt: (epochMs) => local(state.storage.setAlarm(epochMs)),
        pause: (millis) => Effect.sleep(millis),
      }
      return { assistant, store, timer }
    }

    /** Runs bot logic with services bound to the calling request's runtime context. */
    const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const { assistant, store, timer } = services(yield* Effect.context<RuntimeContext>())
        return yield* effect.pipe(
          Effect.provideService(WhatsApp, whatsApp),
          Effect.provideService(Assistant, assistant),
          Effect.provideService(ChatStore, store),
          Effect.provideService(Timer, timer),
        )
      })

    // Runtime phase: this instance's RPC methods and alarm.
    return Effect.succeed({
      receive: (message: IncomingMessage) => run(safely(receiveMessage(message))),
      guideEcho: (chat: WaId) => run(safely(receiveGuideEcho(chat))),
      contactCommand: (chat: WaId, action: ContactAction, admin: WaId) =>
        run(safely(receiveContactCommand(chat, action, admin))),
      contactHelp: (admin: WaId) => run(safely(sendContactHelp(admin))),
      alarm: () =>
        Effect.gen(function* () {
          const chat = yield* state.storage.get<WaId>(CHAT_KEY)
          if (chat === undefined) return
          const outcome = yield* run(safely(sendDueReply(chat)))
          yield* Effect.logInfo("delayed reply", { outcome })
        }),
    })
  }).pipe(Effect.provide(Cloudflare.Workers.AIBinding)),
) {}
