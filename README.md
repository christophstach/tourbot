# Tour Guide WhatsApp- und LINE-Bot

Antwortet höflich auf WhatsApp- und LINE-Nachrichten deiner Kunden und läuft **kostenlos** auf Cloudflare Workers. Beide Kanäle laufen über dieselbe Logik (Wartezeiten, Nachtruhe, Kontakte, Datenbank). Du kannst auch nur einen davon einrichten.

**Sprache:** Der Bot antwortet in der Sprache und Schrift des Kunden: Englisch auf Englisch, traditionelles Chinesisch (繁體) auf traditionell, vereinfachtes (简体) auf vereinfacht. Dein Stil (kurz, herzlich, locker) gilt in beiden Sprachen.
Gebaut mit **Effect**, **Alchemy** (Infrastructure as Effects), **TypeScript 7 / Effect tsgo**, **oxlint** und **oxfmt**.

| Kunde schickt                                | Bot macht                                                                                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Tourfrage („Wo treffen wir uns?“)            | Antwortet aus `src/tourInfo.ts`                                                                                                              |
| Fotos, Geschichten, Danke, Smalltalk         | Passende Emoji-Reaktion (❤️ 😂 🙏) plus **eine** kurze, herzliche Antwort, danach 2 h nur noch Reaktionen; „Okay, bis morgen“ bekommt nur 👍 |
| Erstattung, Beschwerde, Verlorenes, Unklares | „I'll get back to you personally“ (in deinem Namen), den Rest übernimmst du                                                                  |
| Emoji-Reaktion                               | Nichts                                                                                                                                       |
| Sprachnachricht                              | Bittet freundlich, es zu tippen                                                                                                              |

Wenn **du selbst** in der WhatsApp-Business-App in einem Chat antwortest, hält sich der Bot dort 3 Stunden raus.

**Wie ein Mensch:** Der Bot antwortet nicht sofort, sondern nach einer zufälligen Wartezeit (je nach Art der Nachricht), zeigt vorher kurz „schreibt…“ an und fasst mehrere Nachrichten hintereinander zu einer Antwort zusammen. Nachts (Nachtruhe in der eingestellten Zeitzone) wartet er bis morgens. Antwortest du in der Wartezeit selbst, schickt er nichts. Nur Notfälle beantwortet er sofort, mit der passenden Notrufnummer.

## Kosten: 0 €

| Teil                 | Free-Limit                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Workers   | 100.000 Requests/Tag                                                                                                                         |
| Workers AI (Gemma 4) | 10.000 Neurons/Tag, das sind ca. 1.000 Antworten                                                                                             |
| D1-Datenbank         | 5 GB, 5 Mio. gelesene und 100.000 geschriebene Zeilen pro Tag                                                                                |
| Durable Objects      | 100.000 Requests/Tag, ein Objekt pro Chat für den Timer                                                                                      |
| WhatsApp Cloud API   | Antworten auf Kundennachrichten innerhalb von 24 h sind gratis                                                                               |
| LINE Messaging API   | Antworten innerhalb von ca. 1 Minute (Reply) sind gratis, spätere (Push) zählen gegen das monatliche Freikontingent deines Official Accounts |

Ist das KI-Limit erreicht, schweigt der Bot bis 00:00 UTC. Du siehst alle Nachrichten ohnehin in der App.

## Aufbau

```
alchemy.run.ts          Stack: Worker + Durable Object + D1-Datenbank (Infrastruktur als Code)
src/
  worker.ts             Cloudflare Worker: Webhooks (/webhook WhatsApp, /line LINE), Signaturprüfung, Bindings
  bot.ts                Kernlogik: Nachricht empfangen, Antwort planen, verzögert senden (reines Effect, voll getestet)
  ChatRoom.ts           Durable Object pro Chat: Alarm für die verzögerte Antwort, liest/schreibt die Datenbank
  db/schema.ts          Datenbank-Schema (Drizzle): Kontakte, Nachrichten, wartende Antworten, Reisen
  db/store.ts           Speichern und Laden eines Chats über Drizzle
  schedule.ts           Wartezeiten, Nachtruhe, Zeitzonen, Dauer von „schreibt…“
  tourInfo.ts           ← DEINE Tourdaten und Einstellungen
  resources.ts          D1-Datenbank und Modellwahl
  signature.ts          HMAC-Prüfung der Meta- und LINE-Signatur (WebCrypto)
  domain/               Schemas: WhatsApp- und LINE-Payload, Modell-Antwort, Chat-Zustand, Fehler
  services/             Messenger (leitet an WhatsApp oder LINE weiter), Assistant (LLM), ChatStore, Timer
test/                   @effect/vitest gegen echtes SQLite (node:sqlite), ohne Accounts lauffähig
drizzle/                Migrationen (von drizzle-kit erzeugt, beim Deploy angewendet)
```

**Typsicherheit:** Alles, was von außen kommt (Meta-Webhook, Modell-Antwort, gespeicherter Chat-Zustand), wird mit `effect/Schema` dekodiert, bevor der Code es anfasst. Fehler sind getaggte Typen (`MessengerError`, `AssistantError`, `StoreError`) im Effect-Fehlerkanal. Secrets sind `Redacted`. Telefonnummern und Message-IDs sind gebrandete Typen. Der Compiler läuft mit `strict`, `exactOptionalPropertyTypes` und `noUncheckedIndexedAccess`. oxlint prüft type-aware, unter anderem auf `no-unsafe-*` und `switch-exhaustiveness-check`.

## Setup

### 1. Voraussetzungen

- Node.js 24.11.1+ und pnpm
- Ein kostenloser Cloudflare-Account
- Die **WhatsApp-Business-App** auf deiner Kundennummer, schon eine Weile in Benutzung (für „Coexistence“)

### 2. Installieren und prüfen

```bash
pnpm install          # führt danach automatisch "effect-tsgo patch" aus
pnpm check            # oxfmt --check, oxlint, tsc (TS 7 + Effect-Diagnosen), Tests
```

In VS Code oder Zed die TypeScript-Native-Preview-Extension bzw. „Effect Language Service (tsgo)“ verwenden. `npx @effect/tsgo setup` zeigt die nötigen Editor-Einstellungen.

### 3. Meta / WhatsApp verbinden

1. developers.facebook.com → **Create App** → Typ **Business** → Produkt **WhatsApp** hinzufügen.
2. Unter **WhatsApp → API Setup** deine Nummer hinzufügen und dabei die Option für eine **bestehende WhatsApp-Business-App-Nummer** wählen (Coexistence, per QR-Code oder Code aus der App). Die App funktioniert danach weiter, und der Chatverlauf bleibt.
   Falls deine Nummer noch nicht zugelassen ist, nimm vorerst eine zweite Nummer nur für den Bot.
3. **Phone number ID** notieren.
4. Dauerhaften Token erstellen: business.facebook.com → Einstellungen → Systemnutzer → Token mit `whatsapp_business_messaging` und `whatsapp_business_management`.
5. App-Einstellungen → Allgemein → **App-Geheimcode** kopieren.

### 4. Secrets eintragen

```bash
cp .env.example .env    # und ausfüllen
```

### 5. Tourdaten anpassen

`src/tourInfo.ts` mit deinen Touren, Treffpunkten, Preisen und Regeln füllen. Der Bot antwortet **nur** aus diesem Text.

### 6. Deployen

```bash
pnpm alchemy profile edit    # einmalig: Cloudflare-Login (OAuth oder API-Token)
pnpm deploy                  # erstellt Datenbank, wendet Migrationen an, deployt Worker + Durable Object, gibt die URL aus
```

### 7. Webhook bei Meta eintragen

Meta-App → **WhatsApp → Configuration → Webhook**

- Callback URL: `<ausgegebene URL>/webhook`
- Verify token: dein `VERIFY_TOKEN`
- Felder abonnieren: **`messages`** und **`smb_message_echoes`** (damit der Bot merkt, wenn du selbst antwortest)

### 8. Testen

Von einem anderen Handy schreiben: eine Tourfrage, ein Foto, „Ich habe meine Tasche verloren“. Logs findest du im Cloudflare-Dashboard unter Workers → TourBot → Logs. Zeilen mit `NEEDS_GUIDE` warten auf dich.

### 9. LINE verbinden (optional)

Dafür brauchst du einen **LINE Official Account** (kostenlos), nicht dein privates LINE. Kunden fügen den Account als Freund hinzu (QR-Code oder ID) und schreiben ihm.

1. manager.line.biz → **Official Account erstellen** (Land/Region passend wählen; davon hängt das Freikontingent für Push-Nachrichten ab).
2. Im Official Account Manager → **Einstellungen → Messaging API → Messaging API aktivieren**, Provider anlegen. Damit entsteht ein Kanal in der LINE Developers Console.
3. developers.line.biz → dein Provider → Kanal:
   - **Basic settings → Channel secret** kopieren → `LINE_CHANNEL_SECRET` in `.env`
   - **Messaging API → Channel access token (long-lived) → Issue** → `LINE_CHANNEL_ACCESS_TOKEN` in `.env`
4. `pnpm deploy`, dann in der Developers Console unter **Messaging API → Webhook settings**:
   - Webhook URL: `<ausgegebene URL>/line` → **Verify** (muss „Success“ zeigen)
   - **Use webhook** einschalten
5. Im Official Account Manager → **Einstellungen → Antworteinstellungen**:
   - **Chat** an (nur dann kann der Bot Nachrichten als „gelesen“ markieren, und du kannst selbst antworten)
   - **Webhook** an
   - **Automatische Antworten** und **Begrüßungsnachricht** aus (sonst antworten LINE und der Bot doppelt)

**Was auf LINE anders ist** (Grenzen der LINE-API, ehrlich gesagt):

- **Keine Emoji-Reaktionen.** Bots können auf LINE nicht auf Nachrichten reagieren. Wo der Bot auf WhatsApp ❤️ plus Text schickt, schickt er auf LINE nur den Text. Wo er auf WhatsApp nur 👍 geben würde („ok, bis morgen“), schreibt er auf LINE gar nichts.
- **Deine eigenen Antworten bemerkt er nicht.** Was du im Official Account Manager selbst schreibst, meldet LINE dem Bot nicht. Die 3-Stunden-Pause nach deiner Antwort gibt es auf LINE also nicht, und er kann eine wartende Antwort nicht zurückhalten. Wenn du einen Chat selbst übernehmen willst, schick `ignore line:U…` von deinem Admin-LINE-Konto (siehe unten).
- **Schnellere Antworten.** Eine Antwort innerhalb von ca. 1 Minute ist gratis (Reply-Token). Darum antwortet der Bot auf LINE standardmäßig nach 12–27 Sekunden statt nach Minuten (`SETTINGS.line`). Längere Wartezeiten und Antworten nach der Nachtruhe gehen als Push-Nachricht raus und zählen gegen dein monatliches Freikontingent. Ist das aufgebraucht, kommen diese Antworten nicht an.
- **„schreibt…“** gibt es als Ladeanimation (die drei Punkte), **„gelesen“** nur mit eingeschaltetem Chat (siehe oben).
- **Gruppen** ignoriert der Bot auf LINE, genau wie auf WhatsApp. Er antwortet nur in Einzelchats.
- **Sprachnachrichten** bekommen dieselbe feste englische Bitte, es zu tippen.
- **Befehle von deinem eigenen LINE:** Trag deine LINE-User-ID in `contacts.adminLineIds` ein (LINE Developers Console → dein Kanal → Basic settings → „Your user ID“, beginnt mit `U`). Füg dann deinen Official Account mit deinem privaten LINE als Freund hinzu und schreib ihm:
  - `recent`: die letzten 10 Chats mit Namen (LINE-Anzeigename) und ID zum Kopieren
  - `ignore line:U…`, `allow line:U…`, `reset line:U…`, `status line:U…`: wie bei WhatsApp
  - alles andere: die Befehlsliste. Nachrichten von deinem Admin-Konto gehen nie an die KI.

  Die Bestätigung kommt als kostenlose Antwort. So geht alles auch ganz ohne WhatsApp.

- Wer deinem Official Account schreibt, ist ein Kunde. Deshalb antwortet der Bot auf LINE standardmäßig **allen** (`contacts.lineMode: "ignore_list"`), auch wenn WhatsApp auf `allow_list` steht.

## Datenbank

Alles, was der Bot sich merkt, liegt in einer **Cloudflare-D1-Datenbank** (SQLite), angesprochen über **Drizzle ORM**:

| Tabelle                                   | Inhalt                                                                                                                                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contacts`                                | jeder Chat (WhatsApp-Nummer oder `line:` + LINE-ID, mit Spalte `channel`), der geschrieben hat: freigeschaltet/ignoriert, wann du zuletzt selbst geschrieben hast, wann die nächste Antwort rausgeht |
| `messages`                                | Gesprächsverlauf (Kunde und Bot), die KI sieht davon die letzten Nachrichten                                                                                                                         |
| `pending_messages`                        | Nachrichten, deren verzögerte Antwort noch aussteht                                                                                                                                                  |
| `processed_messages`                      | nur die IDs verarbeiteter Nachrichten, gegen doppelte Zustellung (30 Tage)                                                                                                                           |
| `trips`, `itinerary_days`, `trip_members` | Reisen, Tagesprogramm, wer auf welcher Reise ist (für den kommenden Reise-Umbau)                                                                                                                     |

**Schema ändern:** `src/db/schema.ts` anpassen, dann `pnpm db:generate`. Das erzeugt eine neue Migration in `drizzle/`. Die committen, und `pnpm deploy` wendet sie an. Bereits angewendete Migrationen nie ändern.

**Reinschauen:** im Cloudflare-Dashboard unter Storage & Databases → D1 → BotDb → Console, oder lokal mit `pnpm db:studio`.

## Private Nummer (Coexistence)

Über Metas **Coexistence** kann deine bestehende Nummer in der WhatsApp-Business-App bleiben und gleichzeitig mit der Cloud API (dem Bot) verbunden werden. Chatverlauf und Kontakte bleiben erhalten. Wichtig, wenn das deine **private** Nummer ist:

- **Der Bot sieht dann jede Einzelnachricht**, auch von Familie und Freunden. Ohne Einstellung würde er ihnen antworten.
- **Gruppen** bekommt der Bot nicht zu sehen, dort antwortet er nie.
- Wenn du selbst in einem Chat schreibst, hält er sich dort wie gewohnt 3 Stunden raus.

So stellst du ein, wem er antwortet (`contacts` in `src/tourInfo.ts`):

- `mode: "allow_list"` (Standard): Er antwortet **nur** Nummern in `allow` oder per `allow`-Befehl freigeschalteten. Sicher für eine private Nummer, du musst aber jeden Kunden freischalten.
- `mode: "ignore_list"`: Er antwortet allen außer den Nummern in `ignore`. Passt für eine reine Business-Nummer.
- `adminNumbers`: deine Zweitnummer (oder die eines Vertrauten). Von dort schickst du Befehle an deine Business-Nummer, die sofort wirken, ohne neues Deployment:
  - `ignore +49 151 2345678`: Bot antwortet dieser Nummer nie
  - `allow +49 151 2345678`: Bot antwortet dieser Nummer
  - `reset +49 151 2345678`: zurück zur Einstellung aus `SETTINGS`
  - `status +49 151 2345678`: zeigt, wie die Nummer behandelt wird
  - für LINE-Chats dieselben Befehle mit der LINE-ID statt der Nummer, z. B. `ignore line:U4af49806…`
  - `recent`: die letzten 10 Chats mit Name und ID

  Der Bot bestätigt jeden Befehl. Andere Nachrichten von dieser Nummer beantwortet er mit der Befehlsliste, nie mit der KI.

Ignorierte Nummern bekommen keine Antwort, keine Reaktion und keine blauen Haken vom Bot.

## Anpassen

- **Modell wechseln:** `MODEL` in `src/resources.ts`, z. B. `@cf/qwen/qwen3-30b-a3b-fp8` für viele chinesischsprachige Kunden.
- **Ton und Regeln:** `systemPrompt` in `src/services/Assistant.ts`
- **Zeiten und Verhalten:** `SETTINGS` in `src/tourInfo.ts`, danach `pnpm deploy`:
  - `replyDelayMinutes`: Wartezeit pro Art (Tourfrage, Smalltalk, „braucht dich“), jeweils `min`/`max` in Minuten
  - `bundleGapMinutes`: Mindestabstand nach der letzten Nachricht, damit mehrere Nachrichten eine Antwort bekommen
  - `quietHours`: Nachtruhe an/aus, `start`/`end`, `timeZone` (beim Reisen anpassen, z. B. `"Asia/Tokyo"`), `spreadMinutes`
  - `typingIndicator`: „schreibt…“ an/aus
  - `contacts`: wem der Bot antwortet, siehe „Private Nummer“ oben
  - `reactions`: Emoji-Reaktionen an/aus und `rules` (wann welches Emoji, und ob zusätzlich Text kommt). Standard: Fotos ❤️ plus Text, Witze und Geschichten 😂 plus Text, Danke 🙏 plus Text, kurze Infos wie „Okay, bis morgen“ nur 👍. Die Reihenfolge ist die Priorität: Pro Gesprächsrunde gibt es höchstens eine Reaktion, auf die wichtigste Nachricht. `never` und `neverOn`: wo nie reagiert wird (Beschwerden, Erstattungen, Notfälle, Krankheit).
  - `humanTakeoverMinutes`, `chitchatCooldownMinutes`, `historyTurns`
- **Lokal entwickeln:** `pnpm dev`
- **Alles entfernen:** `pnpm destroy`

## Regeln

- WhatsApp erlaubt nur Business-Bots. Allgemeine „frag mich alles“-KI-Chatbots sind seit 15.01.2026 auf der Business-API verboten. Halte den Bot bei deinen Touren.
- Der Bot **antwortet** nur. Kunden von dir aus anzuschreiben braucht von Meta genehmigte Templates und ist nicht eingebaut.
