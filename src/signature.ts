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

/**
 * Verifies Meta's `X-Hub-Signature-256` header (HMAC-SHA256 of the raw body with the App Secret).
 * Uses WebCrypto, which is available both in Cloudflare Workers and in Node.
 * Any crypto failure counts as an invalid signature.
 */
export const isValidSignature = (
  appSecret: Redacted.Redacted<string>,
  rawBody: string,
  header: string | undefined,
): Effect.Effect<boolean> => {
  if (header?.startsWith("sha256=") !== true) return Effect.succeed(false)
  const given = header.slice("sha256=".length)
  const encoder = new TextEncoder()
  return Effect.tryPromise(async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(Redacted.value(appSecret)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody))
    return constantTimeEqual(toHex(signature), given)
  }).pipe(Effect.orElseSucceed(() => false))
}
