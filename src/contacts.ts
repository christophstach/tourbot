import { channelOf } from "./domain/Chat.ts"
import type { Settings } from "./tourInfo.ts"

/** How the guide marked one chat with a command. "none" = follow the settings. */
export type ContactMark = "none" | "ignored" | "allowed"

export type ContactAction = "ignore" | "allow" | "reset" | "status"

/** A command the guide sent from one of `contacts.adminNumbers`. */
export type ContactCommand =
  | { readonly _tag: "Contact"; readonly action: ContactAction; readonly chat: string }
  | { readonly _tag: "Recent" }
  | { readonly _tag: "Help" }

/** Phone numbers as WhatsApp IDs: digits only, international format, no "+" or leading zeros. */
export const normalizeNumber = (value: string): string => value.replace(/\D/g, "").replace(/^0+/, "")

const LINE_ENTRY = /^\s*line:\s*(U[0-9a-f]{32})\s*$/i

/** A list entry or command target as a chat ID: "line:U…" for LINE, digits for WhatsApp. */
export const normalizeContact = (value: string): string => {
  const line = LINE_ENTRY.exec(value)?.[1]
  return line === undefined ? normalizeNumber(value) : `line:U${line.slice(1).toLowerCase()}`
}

const ACTIONS: ReadonlyArray<ContactAction> = ["ignore", "allow", "reset", "status"]

/**
 * Parses "ignore +49 151 2345678", "allow 886912345678", "reset line:U…", "status …".
 * Anything else from an admin number counts as a request for help.
 */
export const parseContactCommand = (text: string): ContactCommand => {
  if (/^\s*(recent|list)\s*$/i.test(text)) return { _tag: "Recent" }
  const match = /^\s*(\w+)\s+(\+?[\d\s()./-]{6,}|line:\s*U[0-9a-f]{32})\s*$/i.exec(text)
  const action = match?.[1]?.toLowerCase()
  const chat = normalizeContact(match?.[2] ?? "")
  const known = ACTIONS.find((candidate) => candidate === action)
  return known !== undefined && chat.length >= 6 ? { _tag: "Contact", action: known, chat } : { _tag: "Help" }
}

/** Whether a chat belongs to the guide: a number in `adminNumbers` or a LINE account in `adminLineIds`. */
export const isAdmin = (chat: string, contacts: Settings["contacts"]): boolean =>
  channelOf(chat) === "line"
    ? contacts.adminLineIds.some((admin) => normalizeContact(`line:${admin.replace(/^\s*line:\s*/i, "")}`) === chat)
    : contacts.adminNumbers.some((admin) => normalizeNumber(admin) === chat)

/**
 * Whether the bot may answer this chat. A command beats the lists in SETTINGS:
 * "ignored" always stays quiet, "allowed" always answers.
 */
export const botMayAnswer = (chat: string, mark: ContactMark, contacts: Settings["contacts"]): boolean => {
  if (mark === "ignored") return false
  if (mark === "allowed") return true
  const listed = (list: ReadonlyArray<string>) => list.some((entry) => normalizeContact(entry) === chat)
  if (listed(contacts.ignore)) return false
  const mode = channelOf(chat) === "line" ? contacts.lineMode : contacts.mode
  if (mode === "allow_list") return listed(contacts.allow)
  return true
}

export const HELP_TEXT = `Tourbot commands (send from your admin number or admin LINE account):
recent                  → the latest chats with name and ID, to copy into a command
ignore +49 151 2345678  → bot never answers this number
allow +49 151 2345678   → bot answers this number (needed in allow_list mode)
reset +49 151 2345678   → back to the default from SETTINGS
status +49 151 2345678  → show how this number is handled
LINE chats work the same with their ID instead of a number, e.g. "ignore line:U1234…"`
