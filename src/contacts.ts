import type { Settings } from "./tourInfo.ts"

/** How the guide marked one chat with a command. "none" = follow the settings. */
export type ContactMark = "none" | "ignored" | "allowed"

export type ContactAction = "ignore" | "allow" | "reset" | "status"

/** A command the guide sent from one of `contacts.adminNumbers`. */
export type ContactCommand =
  | { readonly _tag: "Contact"; readonly action: ContactAction; readonly number: string }
  | { readonly _tag: "Help" }

/** Phone numbers as WhatsApp IDs: digits only, international format, no "+" or leading zeros. */
export const normalizeNumber = (value: string): string => value.replace(/\D/g, "").replace(/^0+/, "")

const ACTIONS: ReadonlyArray<ContactAction> = ["ignore", "allow", "reset", "status"]

/**
 * Parses "ignore +49 151 2345678", "allow 886912345678", "reset …", "status …".
 * Anything else from an admin number counts as a request for help.
 */
export const parseContactCommand = (text: string): ContactCommand => {
  const match = /^\s*(\w+)\s+(\+?[\d\s()./-]{6,})\s*$/.exec(text)
  const action = match?.[1]?.toLowerCase()
  const number = normalizeNumber(match?.[2] ?? "")
  const known = ACTIONS.find((candidate) => candidate === action)
  return known !== undefined && number.length >= 6 ? { _tag: "Contact", action: known, number } : { _tag: "Help" }
}

export const isAdmin = (number: string, contacts: Settings["contacts"]): boolean =>
  contacts.adminNumbers.some((admin) => normalizeNumber(admin) === number)

/**
 * Whether the bot may answer this chat. A command beats the lists in SETTINGS:
 * "ignored" always stays quiet, "allowed" always answers.
 */
export const botMayAnswer = (number: string, mark: ContactMark, contacts: Settings["contacts"]): boolean => {
  if (mark === "ignored") return false
  if (mark === "allowed") return true
  const listed = (list: ReadonlyArray<string>) => list.some((entry) => normalizeNumber(entry) === number)
  if (listed(contacts.ignore)) return false
  if (contacts.mode === "allow_list") return listed(contacts.allow)
  return true
}

export const HELP_TEXT = `Tourbot commands (send from your admin number):
ignore +49 151 2345678  → bot never answers this number
allow +49 151 2345678   → bot answers this number (needed in allow_list mode)
reset +49 151 2345678   → back to the default from SETTINGS
status +49 151 2345678  → show how this number is handled`
