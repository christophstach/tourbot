// ============================================================
//  EDIT THIS FILE: it is everything the bot knows about you.
//  The bot only answers from TOUR_INFO. Anything not covered
//  goes to you instead of being guessed.
// ============================================================

export const GUIDE_NAME = "Salome"

export const TOUR_INFO = `
## About me
- I'm Salome, a licensed tour guide in Taipei.
- I usually reply personally in the evening.

## My tours
- Old Taipei Walking Tour: daily 9:00–12:30. Meeting point: Exit 2 of Longshan Temple MRT station. I hold a yellow umbrella.
- Night Market Food Tour: Tue–Sun 18:30–21:30. Meeting point: Raohe Night Market main gate (Ciyou Temple side).
- Jiufen & Shifen Day Trip: Sat & Sun 8:00–18:00. Pickup in front of Taipei Main Station, East Gate 3.

## Prices & booking
- Walking tour NT$900, food tour NT$1,500 (food included), day trip NT$2,800 (transport included).
- Book through my website or by message. Payment in cash on the day or LINE Pay.

## Practical tips
- Wear comfortable shoes. Bring water, sunscreen and a small umbrella (rain is common).
- Tours run in light rain. If there's a typhoon warning I message everyone the night before.

## Cancellation
- Free cancellation up to 24 hours before. After that, 50% fee.

## Pass to me (never handle these)
- Refunds, complaints, lost items, medical issues, emergencies, special requests, private tour quotes.
`

export interface MinuteRange {
  readonly min: number
  readonly max: number
}

export interface ReactionRule {
  /** What kind of customer message this is for, in plain English (the model reads it). */
  readonly when: string
  readonly emoji: string
  /** true = reaction plus a short text reply, false = only the reaction. */
  readonly text: boolean
}

export interface Settings {
  readonly humanTakeoverMinutes: number
  readonly chitchatCooldownMinutes: number
  readonly historyTurns: number
  readonly replyDelayMinutes: {
    readonly tour_question: MinuteRange
    readonly chitchat: MinuteRange
    readonly needs_guide: MinuteRange
  }
  readonly bundleGapMinutes: number
  readonly quietHours: {
    readonly enabled: boolean
    readonly start: string
    readonly end: string
    readonly timeZone: string
    readonly spreadMinutes: number
  }
  readonly typingIndicator: boolean
  /** LINE replies differ: a reply within about a minute is free, a later one uses the monthly push quota. */
  readonly line: {
    /** Delays for LINE chats, used instead of `replyDelayMinutes`. Fractions are fine: 0.25 = 15 s. */
    readonly replyDelayMinutes: Settings["replyDelayMinutes"]
    readonly bundleGapMinutes: number
    /** How long a LINE reply token is used; after that the reply is a push message. */
    readonly replyTokenSeconds: number
  }
  readonly contacts: {
    /**
     * "ignore_list": answer everyone except numbers on `ignore` (fine for a pure business number).
     * "allow_list": answer only numbers on `allow` (safer when the bot runs on your private number).
     */
    readonly mode: "ignore_list" | "allow_list"
    /** Numbers the bot never answers: family, friends, colleagues. International format, e.g. "+49 151 2345678". */
    readonly ignore: ReadonlyArray<string>
    /** Numbers the bot answers in allow_list mode. */
    readonly allow: ReadonlyArray<string>
    /**
     * LINE chats: "ignore_list" (default) answers everyone who writes to your LINE Official Account,
     * because only customers have it. Entries in `ignore`/`allow` for LINE look like "line:U1234…".
     */
    readonly lineMode: "ignore_list" | "allow_list"
    /**
     * Your own LINE account(s), as LINE user IDs ("U" + 32 characters). Messages from these to your
     * Official Account are commands, never answered by the AI. Find your ID in the LINE Developers
     * Console → your channel → Basic settings → "Your user ID".
     */
    readonly adminLineIds: ReadonlyArray<string>
    /** Your other phone(s). Messages from these are commands (ignore / allow / reset / status), never answered by the AI. */
    readonly adminNumbers: ReadonlyArray<string>
  }
  readonly reactions: {
    readonly enabled: boolean
    /**
     * When to react with which emoji, and whether a text reply follows. The model picks the matching rule.
     * The order is the priority: in a round with several messages, the bot reacts once,
     * on the message whose rule comes first (e.g. the photo before the thanks).
     */
    readonly rules: ReadonlyArray<ReactionRule>
    /** Topics that never get a reaction, because an emoji would feel wrong there. */
    readonly never: string
    /** Message kinds that never get a reaction, whatever the model says. */
    readonly neverOn: ReadonlyArray<"tour_question" | "chitchat" | "needs_guide" | "emergency">
  }
}

/** Behaviour knobs. All durations in minutes. */
export const SETTINGS: Settings = {
  /** After you reply yourself in a chat, the bot stays quiet there this long. */
  humanTakeoverMinutes: 180,
  /** At most one "thanks for sharing" per customer within this window. */
  chitchatCooldownMinutes: 120,
  /** How many recent turns the model sees for context. */
  historyTurns: 6,

  /**
   * Replies wait a random time within [min, max] minutes, so they look typed by you.
   * Emergencies are always answered at once.
   */
  replyDelayMinutes: {
    tour_question: { min: 2, max: 8 },
    chitchat: { min: 10, max: 45 },
    needs_guide: { min: 3, max: 10 },
  },
  /** Messages arriving in a row are answered together, at least this long after the last one. */
  bundleGapMinutes: 1,

  /** No replies at night (local time of `timeZone`). Replies wait until the end, plus a little. */
  quietHours: {
    enabled: true,
    start: "23:00",
    end: "07:00",
    /** IANA time zone, e.g. "Europe/Berlin", "Asia/Tokyo", "Asia/Shanghai". Change it when you travel. */
    timeZone: "Europe/Berlin",
    /** Random extra minutes after `end`, so the morning replies don't all go out at 07:00 sharp. */
    spreadMinutes: 30,
  },

  /** Show "typing…" (WhatsApp) or the loading animation (LINE) for a few seconds before each reply. */
  typingIndicator: true,

  /**
   * LINE: a reply sent within about a minute of the customer's message is free. Later replies
   * (longer delays, quiet hours) are push messages, which count against your LINE Official
   * Account's monthly free messages. So LINE answers faster by default: 12–27 seconds, plus up to 20 seconds of loading animation.
   */
  line: {
    replyDelayMinutes: {
      tour_question: { min: 0.2, max: 0.45 },
      chitchat: { min: 0.2, max: 0.45 },
      needs_guide: { min: 0.2, max: 0.45 },
    },
    bundleGapMinutes: 0.2,
    replyTokenSeconds: 50,
  },

  /**
   * Who the bot talks to. Important if it runs on your private number: friends and family
   * must never get bot replies. Lists here need a redeploy; commands from an admin number
   * ("ignore +49…", "allow +49…") work at once.
   */
  contacts: {
    mode: "allow_list",
    lineMode: "ignore_list",
    ignore: [],
    allow: [],
    adminNumbers: [],
    adminLineIds: [],
  },

  /**
   * Emoji reactions, like yours: at most one per round of messages, on the latest one.
   * Messages that match no rule get no reaction.
   */
  reactions: {
    enabled: true,
    rules: [
      { when: "photos or travel memories", emoji: "❤️", text: true },
      { when: "jokes or funny stories", emoji: "😂", text: true },
      { when: "thanks or praise", emoji: "🙏", text: true },
      {
        when: 'short updates or acknowledgments that need no answer, like "we\'re at the meeting point" or "ok, see you tomorrow"',
        emoji: "👍",
        text: false,
      },
    ],
    never: "complaints, refunds, emergencies, illness or any other serious or sad topic",
    neverOn: ["needs_guide", "emergency"],
  },
}
