import * as Data from "effect/Data"
import * as Effect from "effect/Effect"

export class HttpError extends Data.TaggedError("HttpError")<{
  readonly status: number | undefined
  readonly cause: unknown
}> {}

/**
 * POST a JSON body and return the parsed JSON response as `unknown`.
 * Callers decode the result with a Schema, so nothing untyped leaks out.
 */
export const postJson = (
  url: string,
  headers: Readonly<Record<string, string>>,
  body: unknown,
): Effect.Effect<unknown, HttpError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
          signal,
        }),
      catch: (cause) => new HttpError({ status: undefined, cause }),
    })
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) => new HttpError({ status: response.status, cause }),
    })
    if (!response.ok) {
      return yield* new HttpError({ status: response.status, cause: text })
    }
    return yield* Effect.try({
      try: (): unknown => (text === "" ? null : JSON.parse(text)),
      catch: (cause) => new HttpError({ status: response.status, cause }),
    })
  })
