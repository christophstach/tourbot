import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type { ChatState } from "../domain/ChatState.ts"
import type { StoreError } from "../domain/Errors.ts"
import type { ChatId } from "../domain/Chat.ts"

/** One chat in the admin's "recent" list. */
export interface ChatSummary {
  readonly chat: ChatId
  readonly name: string | null
  readonly contact: ChatState["contact"]
}

/** Reads and writes one chat's state. The implementation is the database (`src/db/store.ts`). */
export interface ChatStoreShape {
  readonly get: (chat: ChatId) => Effect.Effect<ChatState, StoreError>
  readonly set: (chat: ChatId, state: ChatState) => Effect.Effect<void, StoreError>
  /** The chats with the latest messages, newest first. */
  readonly recent: (limit: number) => Effect.Effect<ReadonlyArray<ChatSummary>, StoreError>
}

export class ChatStore extends Context.Service<ChatStore, ChatStoreShape>()("tourbot/ChatStore") {}
