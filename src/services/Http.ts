import * as Data from "effect/Data"
import * as Effect from "effect/Effect"

export class HttpError extends Data.TaggedError("HttpError")<{
  readonly status: number | undefined
  readonly cause: unknown
}> {}

/**
 * Sends a request and returns the parsed JSON response as `unknown`.
 * Callers decode the result with a Schema, so nothing untyped leaks out.
 */
const requestJson = (
  method: "GET" | "POST",
  url: string,
  headers: Readonly<Record<string, string>>,
  body?: unknown,
): Effect.Effect<unknown, HttpError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(url, {
          method,
          headers: method === "POST" ? { "content-type": "application/json", ...headers } : headers,
          ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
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

/** POST a JSON body; returns the parsed JSON response as `unknown`. */
export const postJson = (
  url: string,
  headers: Readonly<Record<string, string>>,
  body: unknown,
): Effect.Effect<unknown, HttpError> => requestJson("POST", url, headers, body)

/** GET; returns the parsed JSON response as `unknown`. */
export const getJson = (url: string, headers: Readonly<Record<string, string>>): Effect.Effect<unknown, HttpError> =>
  requestJson("GET", url, headers)
