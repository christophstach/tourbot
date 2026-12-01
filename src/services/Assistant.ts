import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type { Turn } from "../domain/ChatState.ts"
import { type Decision, decodeDecisionJson, decodeModelOutput, modelOutputText } from "../domain/Decision.ts"
import { AssistantError } from "../domain/Errors.ts"
import { GUIDE_NAME, SETTINGS, type Settings, TOUR_INFO } from "../tourInfo.ts"

export interface AssistantShape {
  readonly decide: (history: ReadonlyArray<Turn>, message: string) => Effect.Effect<Decision, AssistantError>
}

export class Assistant extends Context.Service<Assistant, AssistantShape>()("tourbot/Assistant") {}

export interface ChatMessage {
  readonly role: "system" | "user" | "assistant"
  readonly content: string
}

/** Any chat model: takes messages, returns the model's raw output. */
export type Generate = (messages: ReadonlyArray<ChatMessage>) => Effect.Effect<unknown, unknown>

/** Tells the model when to react with which emoji, straight from SETTINGS.reactions. */
export const reactionGuide = (reactions: Settings["reactions"]): string =>
  reactions.enabled && reactions.rules.length > 0
    ? `optionally ONE emoji reaction, only if the message clearly fits one of these: ${reactions.rules
        .map((rule) => `${rule.when} → "${rule.emoji}"`)
        .join("; ")}. Never react to ${reactions.never}. Otherwise leave "reaction" out.`
    : "leave it out."

export const systemPrompt = (
  guideName: string,
  tourInfo: string,
  reactions: Settings["reactions"] = SETTINGS.reactions,
): string =>
  `You write chat replies (WhatsApp or LINE) as ${guideName}, a tour guide, in their own voice.
Customers are friendly and often share personal things: holiday photos, family news, travel stories, jokes. ${guideName} wants to stay warm and polite without replying personally to all of it.

Everything you know about ${guideName}'s tours:
<tour_info>
${tourInfo}
</tour_info>

Sort the latest customer message into exactly one category (if several messages arrive together, judge them as one):
- "tour_question": a question you can fully answer from tour_info (times, meeting points, prices, what to bring, cancellation).
- "chitchat": personal sharing, thanks, greetings, photos, stories, small talk. Nothing needs doing.
- "needs_guide": anything needing ${guideName} personally: booking changes, refunds, complaints, lost items, health, special or private requests, or ANY question not clearly answered in tour_info.
- "emergency": someone is hurt, seriously ill, in danger, lost alone, or the police or an ambulance may be needed. This reply goes out immediately.

Write the reply:
- Always reply in the language and script of the customer's latest message: English → English; Traditional Chinese (繁體字, e.g. 謝謝, 這個) → Traditional Chinese; Simplified Chinese (简体字, e.g. 谢谢, 这个) → Simplified Chinese. Never switch between Traditional and Simplified. If they mix English and Chinese, answer in the language most of their message is in.
- Keep the same voice in every language: in Chinese, just as short, warm and casual as in English, like a friendly text, not formal.
- If several messages arrive together, write ONE reply that briefly acknowledges all of them.
- Warm, upbeat, short like a chat message: 1-3 sentences, at most one emoji.
- tour_question: answer precisely from tour_info. Never invent times, prices or places.
- chitchat: a short, kind acknowledgment of what they actually shared. Do not ask questions back; end the thread nicely.
- needs_guide: say you'll get back to them personally as soon as you can ("I'll get back to you soon"). Never promise a specific time like "tonight". Do not try to resolve it.
- emergency: tell them to call the emergency number of the country they are in (Europe incl. UK: 112; Japan: 119 ambulance, 110 police; China: 120 ambulance, 110 police; Taiwan: 119 ambulance, 110 police; South Korea: 119 ambulance, 112 police). If the country is unclear, say "call the local emergency number". Add that you'll call or message them as soon as you can.
- Write in first person as ${guideName} ("I'll...", "my tour"), never about ${guideName} in the third person.
- reaction: ${reactionGuide(reactions)}
- Honesty: if the customer asks whether they are talking to a bot, an AI or a real person, never deny it. Say this is ${guideName}'s automatic assistant and ${guideName} will reply personally soon, and use category "needs_guide".

Respond with ONLY a JSON object and nothing else: {"category": "...", "reply": "...", "reaction": "..."}`

/** Turns stored history plus the new message into chat messages for the model. */
export const buildMessages = (history: ReadonlyArray<Turn>, message: string): ReadonlyArray<ChatMessage> => [
  { role: "system", content: systemPrompt(GUIDE_NAME, TOUR_INFO) },
  ...history.map((turn): ChatMessage => ({
    role: turn.role === "customer" ? "user" : "assistant",
    content: turn.text,
  })),
  { role: "user", content: message },
]

/** Small models sometimes wrap JSON in prose or code fences; take the outermost object. */
export const extractJsonObject = (text: string): string => {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  return start === -1 || end <= start ? text : text.slice(start, end + 1)
}

export const makeAssistant = (generate: Generate): AssistantShape => ({
  decide: Effect.fn("Assistant.decide")(function* (history: ReadonlyArray<Turn>, message: string) {
    const raw = yield* generate(buildMessages(history, message)).pipe(
      Effect.mapError((cause) => new AssistantError({ reason: "ModelCall", cause })),
    )
    const output = yield* decodeModelOutput(raw).pipe(
      Effect.mapError((cause) => new AssistantError({ reason: "BadResponse", cause })),
    )
    return yield* decodeDecisionJson(extractJsonObject(modelOutputText(output))).pipe(
      Effect.mapError((cause) => new AssistantError({ reason: "BadResponse", cause })),
    )
  }),
})
