# Architecture

Krikbuzz Live is one Node.js process (`server.ts`) that serves the Next.js site and API, holds the
live WebSocket connections, runs the ball simulator, and loads a small toxicity model. Postgres is the
only store the app needs.

## System diagram

```mermaid
flowchart LR
  subgraph Browser["Browser or installed app (PWA)"]
    UI["Next.js pages<br/>match centre, chat, predict, Ask"]
    SW["Service worker<br/>offline scorecard, wicket alerts"]
  end

  subgraph Server["Node.js process (server.ts)"]
    NEXT["Next.js App Router<br/>pages + /api routes"]
    HUB["WebSocket hub /ws<br/>replay by seq, fan-out, backpressure"]
    SIM["Simulator<br/>1 ball every 3 s"]
    MOD["Chat moderation<br/>word list, MiniLM toxicity model"]
    AI["AI client<br/>budgets per model, fallbacks"]
  end

  PG[("Postgres<br/>users, matches, balls,<br/>predictions, chat, push")]
  LLM["Gemini / Groq<br/>(optional keys)"]
  PUSH["Browser push services<br/>Google, Mozilla, Microsoft, Apple"]

  UI -- "HTTPS: login, snapshot, chat, predict, ask" --> NEXT
  UI <-- "WebSocket: balls, chat, leaderboard" --> HUB
  SW -- "caches snapshot and pages" --> NEXT
  NEXT --> PG
  NEXT --> MOD
  SIM --> PG
  SIM -- "publishBall" --> HUB
  HUB -- "replay missed balls" --> PG
  MOD --> AI
  SIM -- "commentary, recaps" --> AI
  AI --> LLM
  SIM -- "wicket alert" --> PUSH
  PUSH --> SW
```

Everything reaches the fans through one doorway (`publishBall` / `publishEvent` in
`src/server/realtime/publish.ts`): the timer, the admin Simulate button, chat and scoring all announce
through it, and the hub sends to every fan watching that match.

## The life of one ball

```mermaid
sequenceDiagram
  participant Sim as Simulator
  participant DB as Postgres
  participant Hub as WebSocket hub
  participant Fan as Fan's browser
  participant AI as Gemini / Groq
  Sim->>DB: INSERT ball with the next seq (unique per match)
  Note over Sim,DB: saved first, with a built-in commentary line
  Sim->>Hub: publishBall(match, ball)
  Hub->>Fan: {"type":"ball","seq":N,...}
  alt a four, six or wicket, and someone is watching
    Sim->>AI: a nicer one-line commentary (max 12 words)
    AI-->>Sim: line
    Sim->>DB: update the ball's commentary
    Sim->>Hub: {"type":"commentary","seq":N}
  end
  alt the over just ended
    Sim->>DB: score everyone's prediction for that over
    Sim->>Hub: {"type":"leaderboard", top 10}
  end
  alt a wicket
    Sim-->>Fan: web push notification to followers
  end
```

**Reconnecting.** The browser remembers the last `seq` it has and reconnects with
`/ws?matchId=demo&since=<seq>`. The hub registers the fan first (so new balls queue up), replays every
stored ball after `since` from the database in steps of 500, waiting for the phone to take each step,
then sends the queued live balls, skipping any it already sent. If the hub ever sees a gap in `seq`,
it fetches the missing balls before sending anything newer. The browser also has a watchdog: no ball
for 10 seconds, it checks over HTTP and reconnects with back-off (1 s doubling to 8 s, with jitter).

## Chat: what happens to one message

```mermaid
flowchart TD
  A["POST /api/matches/:id/chat"] --> B{"logged in?"}
  B -- no --> E401["401"]
  B -- yes --> C{"more than 5 in 10 s?"}
  C -- yes --> E429["429 + Retry-After"]
  C -- no --> D["word list (catches disguised words, threats, wishing harm)"]
  D -- abusive --> E422["422, a strike, never shown"]
  D -- clean --> F["MiniLM toxicity model"]
  F -- "score >= 0.90" --> E422
  F -- "score < 0.40" --> G{"muted?"}
  F -- "0.40 to 0.90: unsure" --> H["language model, max 1.2 s, strict JSON"]
  H -- abuse --> E422
  H -- "allow, or no answer in time" --> G
  G -- yes --> E403["403 + Retry-After"]
  G -- no --> S["save, broadcast to everyone"]
  S -. "unsure and the AI did not answer" .-> R["re-check in the background;<br/>if abusive: delete + chat_deleted"]
```

Five blocked messages in 10 minutes mute a fan for 60 seconds. Abuse always gets 422, so the
contract holds even with no AI key and the model switched off.

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  users ||--o{ push_subscriptions : follows
  matches ||--o{ balls : has
  matches ||--o{ predictions : "is guessed in"
  matches ||--o{ chat_messages : "is discussed in"
  matches ||--o{ push_subscriptions : "sends alerts for"

  users {
    uuid id PK
    text name
    text email "unique, case-insensitive"
    text password_hash "bcrypt cost 12; empty for Google-only"
    text google_id "unique"
    text role "fan | admin"
  }
  matches {
    text id PK "e.g. demo"
    text team_a
    text team_b
    text status "upcoming | live | completed"
    int overs_limit
    bool looping "the demo plays game after game"
  }
  balls {
    text match_id PK
    int seq PK "1, 2, 3... never repeats"
    int innings "1-2 game 1, 3-4 game 2..."
    int over
    int ball_in_over
    text batsman
    text bowler
    int runs
    text extra_type "wide | noball | bye | legbye"
    int extra_runs
    bool is_legal
    bool is_wicket
    text wicket_kind
    text commentary
  }
  predictions {
    bigint id PK
    uuid user_id FK
    text match_id FK
    int innings
    int over
    text bucket "0-5 | 6-10 | 11+"
    int points "null until the over ends"
  }
  chat_messages {
    bigint id PK
    text match_id FK
    uuid user_id FK
    text text
    int innings "so each game starts a fresh chat"
  }
  push_subscriptions {
    bigint id PK
    text endpoint "a known push service only"
    text p256dh
    text auth
    text match_id FK
    uuid user_id FK
  }
```

One more table stands on its own: `moderation_reviews`, every decision the language model made on an
unsure message, next to the model's score, as data for retraining the small model.

**Rules the database itself enforces**
- `balls (match_id, seq)` is the primary key: two writers can never store two balls with the same number,
  so `seq` has no gaps or repeats even when the timer and the admin Simulate button bowl at the same moment.
- `predictions (user_id, match_id, innings, over)` is unique: one guess per fan per over, however many
  requests arrive at once. A guess is only stored if no ball of that over exists yet (checked in the
  same `INSERT`).
- Emails are unique ignoring case.

**What is derived, not stored.** The scoreboard, scorecard, required rate, partnerships, the innings
summary and every Ask answer are computed from the stored balls. There is one source of truth, and a
replay of the balls always gives the same numbers.

**Keeping it small.** The demo match never ends, so when a new game starts, games older than the
previous one are deleted with their predictions and chat. `seq` keeps counting up, so `since` works
exactly as before.

## Trade-offs

| Decision | Chosen | Instead of | Why |
|---|---|---|---|
| Server shape | One Node process: Next.js, WebSocket hub, simulator together (`server.ts`) | Serverless functions (e.g. Vercel) | WebSockets and a ball every 3 seconds need a process that stays up. One process is simple to run and debug |
| Live transport | Plain WebSocket with `seq` and `since` replay | Server-sent events, Socket.IO | The contract asks for `/ws`. `seq` makes ordering and catch-up exact: the client says what it has, the server sends the rest |
| Source of truth | Postgres for everything durable; replay reads from it | Keeping recent balls in memory | Correct after any restart or reconnect. Costs a read per reconnect, which is fine at this size (see README, "What breaks first") |
| Slow phones | Replay waits for each step; live balls drop a phone more than 1 MB behind | Unbounded buffering | One slow phone must never slow everyone else down or use unlimited memory; a dropped phone reconnects and catches up |
| Chat moderation | Layers: word list, a small local model, a language model only for the unsure middle | A language model on every message | Most messages are decided in under 5 ms with no quota. The model and word list alone still return 422 for clear abuse if the AI is down or out of quota |
| Ask the match | Numbers always come from the stored balls; an AI may only pick the question type from a fixed list | Letting a language model answer (RAG) | A model can invent numbers. Here a wrong number is impossible; an unknown question gets "I can't answer that" |
| Commentary | A built-in line is saved with every ball; an AI upgrades only fours, sixes and wickets, only while someone watches | AI for every ball | No ball ever waits for an AI; free quotas last; lines are capped at 12 words |
| AI providers | Gemini and Groq, each job with its own model, per-model minute and day budgets | One provider | Free quotas are per model; a second provider is a fallback; moderation keeps a reserve so commentary cannot use it up |
| Auth | JWT (HS256, 7 days) in the `Authorization` header, bcrypt cost 12, Google sign-in; role checked on the server for every admin action | Server sessions, cookies | Works the same for the page and for API test clients; the WebSocket needs no login (the score is public) |
| Offline | A service worker caches the last snapshot and pages (network first), never anything that needs a login | No offline support | The offline scorecard bonus, without leaking one person's data to the next person on a shared phone |
| Predictions scoring | Scored once, right after the over's last ball, in one `UPDATE`; +10 exact, +3 neighbouring bucket | Scoring on read | The leaderboard is a cheap sum, and a fresh top 10 is pushed to every fan at once |

## Where the code lives

| Folder | What is in it |
|---|---|
| `server.ts` | Starts Next.js, the WebSocket hub, the simulator and the toxicity model |
| `src/app/` | Pages and API routes |
| `src/lib/cricket/` | The cricket rules: state, scoreboard, scorecard, summary (shared by server and browser) |
| `src/lib/liveMatch.ts` | The browser's live connection: reconnect, back-off, watchdog, catch-up |
| `src/server/realtime/` | The WebSocket hub and the publish doorway |
| `src/server/simulator/` | Ball generator and the 3-second loop |
| `src/server/chat/` | Rate limit, moderation layers, strikes, background re-check |
| `src/server/ai/` | AI client with budgets, toxicity model, commentary, Ask, summaries |
| `src/server/push/` | Wicket alerts |
| `public/sw.js` | Service worker: offline scorecard, push notifications |
| `tests/` | Vitest: API, realtime, moderation, cricket rules, AI fallbacks |
