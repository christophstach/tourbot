import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import { BotState } from "./src/resources.ts"
import TourBot from "./src/worker.ts"

export default Alchemy.Stack(
  "TourBot",
  {
    providers: Cloudflare.providers(),
    // Secrets come from .env by default (Alchemy.Secrets.DotEnv).
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    yield* BotState
    const bot = yield* TourBot
    // Meta's Callback URL is this URL plus "/webhook".
    return { url: bot.url }
  }),
)
