// ============================================================
//  EDIT THIS FILE: it is everything the bot knows about you.
//  The bot only answers from TOUR_INFO. Anything not covered
//  goes to you instead of being guessed.
// ============================================================

export const GUIDE_NAME = "Alex"

export const TOUR_INFO = `
## About me
- I'm Alex, a licensed tour guide in Taipei.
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

/** Behaviour knobs. All durations in minutes. */
export const SETTINGS = {
  /** After you reply yourself in a chat, the bot stays quiet there this long. */
  humanTakeoverMinutes: 180,
  /** At most one "thanks for sharing" per customer within this window. */
  chitchatCooldownMinutes: 120,
  /** How many recent turns the model sees for context. */
  historyTurns: 6,
} as const
