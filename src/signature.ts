import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("")

/** Compares two strings in constant time, so the check doesn't leak timing information. */
const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** HMAC-SHA256 of the raw body with the secret, via WebCrypto (Cloudflare Workers and Node). */
const hmacSha256 = async (secret: Redacted.Redacted, rawBody: string): Promise<ArrayBuffer> => {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(Redacted.value(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  return crypto.subtle.sign("HMAC", key, encoder.encode(rawBody))
}

const toBase64 = (buffer: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(buffer)))

/**
 * Verifies Meta's `X-Hub-Signature-256` header (HMAC-SHA256 of the raw body with the App Secret, hex).
 * Any crypto failure counts as an invalid signature.
 */
export const isValidSignature = (
  appSecret: Redacted.Redacted,
  rawBody: string,
  header: string | undefined,
): Effect.Effect<boolean> => {
  if (header?.startsWith("sha256=") !== true) return Effect.succeed(false)
  const given = header.slice("sha256=".length)
  return Effect.tryPromise(async () => constantTimeEqual(toHex(await hmacSha256(appSecret, rawBody)), given)).pipe(
    Effect.orElseSucceed(() => false),
  )
}

/**
 * Verifies LINE's `x-line-signature` header (HMAC-SHA256 of the raw body with the channel secret, Base64).
 * Any crypto failure counts as an invalid signature.
 */
export const isValidLineSignature = (
  channelSecret: Redacted.Redacted,
  rawBody: string,
  header: string | undefined,
): Effect.Effect<boolean> => {
  if (header === undefined || header === "") return Effect.succeed(false)
  return Effect.tryPromise(async () =>
    constantTimeEqual(toBase64(await hmacSha256(channelSecret, rawBody)), header),
  ).pipe(Effect.orElseSucceed(() => false))
}
