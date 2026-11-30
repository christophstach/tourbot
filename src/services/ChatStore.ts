import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { type ChatState, decodeChatStateJson, emptyChatState, encodeChatStateJson } from "../domain/ChatState.ts"
import { StoreError } from "../domain/Errors.ts"
import type { WaId } from "../domain/WhatsApp.ts"

export interface ChatStoreShape {
  readonly get: (waId: WaId) => Effect.Effect<ChatState, StoreError>
  readonly set: (waId: WaId, state: ChatState) => Effect.Effect<void, StoreError>
}

export class ChatStore extends Context.Service<ChatStore, ChatStoreShape>()("tourbot/ChatStore") {}

/** Chats untouched for a week expire on their own. */
const TTL_SECONDS = 7 * 24 * 60 * 60

const keyFor = (waId: WaId): string => `chat:${waId}`

/** Minimal text KV contract, so the store works with Cloudflare KV and an in-memory map alike. */
export interface TextKv<E> {
  readonly get: (key: string) => Effect.Effect<string | null, E>
  readonly put: (key: string, value: string, ttlSeconds: number) => Effect.Effect<void, E>
}

export const makeChatStore = <E>(kv: TextKv<E>): ChatStoreShape => ({
  get: (waId) =>
    kv.get(keyFor(waId)).pipe(
      Effect.mapError((cause) => new StoreError({ cause })),
      Effect.flatMap((raw) =>
        raw === null
          ? Effect.succeed(emptyChatState)
          : // Corrupt or outdated state is dropped instead of breaking the chat.
            decodeChatStateJson(raw).pipe(Effect.orElseSucceed(() => emptyChatState)),
      ),
    ),
  set: (waId, state) =>
    encodeChatStateJson(state).pipe(
      Effect.flatMap((json) => kv.put(keyFor(waId), json, TTL_SECONDS)),
      Effect.mapError((cause) => new StoreError({ cause })),
    ),
})

/** In-memory KV for tests and local experiments. */
export const makeMemoryKv = (): TextKv<never> & { readonly entries: Map<string, string> } => {
  const entries = new Map<string, string>()
  return {
    entries,
    get: (key) => Effect.sync(() => entries.get(key) ?? null),
    put: (key, value) => Effect.sync(() => void entries.set(key, value)),
  }
}
