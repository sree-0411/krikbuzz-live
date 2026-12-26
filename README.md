# Krikbuzz Live

A live cricket match centre: ball-by-ball scoreboard, predictions, fan chat and AI features.
There is no video. A ball simulator drives an always-live demo match (`demo`), one ball every 3 seconds, forever.

Live: https://krikbuzz-live-production-995cfa25.up.railway.app

Architecture, data model and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

On the live site:

| Role | Email | Password | Can do |
|---|---|---|---|
| Fan | `test.fan@example.com` | `TestFan-32z8Lp6h` | Predict, chat, wicket alerts, Ask |
| Admin | `test.admin@example.com` | `TestAdmin-ssZybURq` | Everything a fan can, plus bowling balls on demand (Simulate panel, `POST /api/matches/demo/simulate`) and changing roles (`/admin`) |

You can also sign up with any email: every new account is a fan. Watching the match and Ask the match need no login.

Running locally, `npm run seed` creates the admin from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in your `.env`; sign up for fan accounts.

## Status

| Area | State |
|---|---|
| M1 Auth and roles (email + password, Google sign-in, admin promotion) | Done |
| M2 Live feed and scorecard (sequenced balls, correct overs and run rate) | Done |
| M3 Realtime (WebSocket fan-out, reconnect replay) | Done |
| M4 Predictions and leaderboard | Done |
| M5 Fan chat, rate limit, moderation | Done: word list, a pre-trained toxicity model, and an optional language model for borderline messages |
| M6 AI commentary and "Ask the match" | Done: built-in commentary on every ball, optional AI upgrade; answers computed from the stored balls |
| G2 Innings summary with 3 highlights | Done |
| M7 Product quality (loading, empty, error states, keyboard and screen-reader basics) | Done: spinners while loading, empty and error states with retry, labelled forms, visible keyboard focus, a skip link, ball chips read aloud in words |
| Bonus: offline scorecard (installable PWA) | Done: the last scorecard, leaderboard, summary and chat stay readable with no network |
| Bonus: push notification on a wicket | Done: "Wicket alerts" on the match page sends a phone or desktop notification for every wicket, even with the page closed (web push) |
| Bonus: voice "Ask the match" | Done: a microphone button in Ask types what you say, and asks it; the answer is shown as text (the browser's own speech recognition) |
| G1 Several servers with Redis | Not built. The rate limiter and the announcements sit behind small interfaces so Redis can be added (see below) |

## Tech stack

- **Next.js 16** (React 19, TypeScript): screens and API routes
- **Custom Node server** (`server.ts`): runs Next.js, the ball simulator and the WebSocket hub (`ws`) in one process
- **Postgres**: users, matches, balls, predictions, chat
- **Auth**: bcrypt (salted) passwords, JWT bearer tokens, Google Identity Services
- **Tests**: Vitest, against a separate `krikbuzz_test` database

## AI tools used

| Tool | Model | Used for |
|---|---|---|
| Claude Code (VS Code extension) | Claude Opus 5.5 (`claude-opus-5-5`) | Planning, writing code and tests, debugging, deployment checks |

## AI usage log

Tool: Claude Code (Claude Opus 5.5). I set the direction and requirements, Claude Code suggested designs and wrote the code and tests, and I tested every feature (browser, phone, live site) and decided what stayed.

| What I asked for | What Claude Code suggested and wrote | What I decided |
|---|---|---|
| Next.js for front end and back end, a SQL database, my own models instead of only APIs, and the app built around one match so more can be added | Postgres, a custom Node server for WebSockets, a layered AI plan (local model first, language model only when needed) | Postgres on Railway, a demo match first, admin promotion as an extra |
| JWT for roles, bcrypt with salt for passwords, Google sign-in, admins able to promote users | Auth routes, server-side role checks on every admin action, "the last admin cannot be demoted" | Tested login and signup in the screens; from then on every feature had to be testable from the front end |
| A way to test a real network drop, a watchdog, and a live test on the deployed site and my phone | `seq`/`since` replay, back-off reconnect, a watchdog for silent drops, a live checking script | Found on my phone that the missed-ball count and the reconnect banner were wrong; had both fixed |
| Asked how many balls the server keeps, and to delete old matches when a new one starts; leaderboard and chat to refresh every new match | Keep only the current and previous game, but never reset the ball numbers (reconnects depend on them) | Accepted keeping the numbers increasing; fresh leaderboard and chat every game |
| Challenged that the toxicity model should understand meaning, not just words; asked what happens if 50 users message at once | A 75-message comparison of 5 local models and 2 language models; a layered design with quotas, a cache and a fallback | Chose to build all 7 steps after seeing the numbers |
| Noticed the Groq usage spike; asked for a separate model for commentary and short commentary "at any cost" | Its own model per job, AI commentary only while someone watches, lines capped at 12 words | Approved, and kept Ask answers built only from match data |
| A full UI redesign from my reference: cards side by side, Ask as a bottom-right pop-up, team scorecards and playing XI, animations; then chat more visible, as the fourth tab | Match centre, tabs, card layout, ball animations, chat tab and phone sheet | Iterated over several rounds until the layout was right |
| Wicket alerts and voice Ask as the bonus | Web push with a service worker, browser speech recognition | Tested alerts on my phone; removed reading answers aloud, text only |

## Run it locally

You need Node 20+ and Docker.

```bash
docker compose up -d        # local Postgres on port 5433
cp .env.example .env        # then fill in JWT_SECRET and the admin settings
npm install
npm run seed                # creates the tables, the demo match and the first admin
npm run dev                 # http://localhost:3000
```

The simulator starts with the server and creates the `demo` match by itself if it is missing.

### Settings (`.env`)

| Name | What it is |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `JWT_SECRET` | 32+ random characters used to sign login tokens |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | The first admin, created by `npm run seed` |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Google OAuth Client ID (public, not a secret). Leave empty to hide the Google button |
| `GEMINI_API_KEY`, `GROQ_API_KEY` | Optional. Without them the app still works fully, using built-in commentary and answers. With one, notable balls get a nicer commentary line, borderline chat messages get a second opinion, rephrased questions are understood and the innings recap is written by the model |
| `GEMINI_MODEL`, `GROQ_MODEL` | Optional: the model chat moderation uses (defaults `gemini-3.1-flash-lite`, `openai/gpt-oss-20b`) |
| `GEMINI_COMMENTARY_MODEL`, `GROQ_COMMENTARY_MODEL` | Optional: the model for commentary, recaps and questions (defaults: Gemini's moderation model, and Groq's `qwen/qwen3.8-27b`). Free quotas are counted per model, so a separate model means commentary can never use up moderation's quota |
| `LLM_PROVIDER`, `MODERATION_PROVIDER` | Optional: which provider goes first for commentary and questions (default Gemini), and for chat moderation (default Groq, the faster one) |
| `LLM_MAX_PER_MIN`, `GEMINI_MAX_PER_MIN`, `GROQ_MAX_PER_MIN` | Optional: the cap on calls per minute for each model (default 10). On moderation's model, background re-checks may use only half, so live moderation always has room |
| `LLM_MAX_PER_DAY`, `GEMINI_MAX_PER_DAY`, `GROQ_MAX_PER_DAY` | Optional: the cap on calls per day for each model (defaults 1000 for Gemini, 95 for Groq, just under its free plan). On moderation's model, other work may use only 70% of the day. Counted since the server started |
| `MODERATION_MODEL_TIMEOUT_MS` | Optional: how long the toxicity model may take before the message is let through (default 1200) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional: the signing keys for wicket alerts (make a pair with `npx web-push generate-vapid-keys`; the subject is a contact like `mailto:you@example.com`). Without them the "Wicket alerts" button is hidden |
| `MODEL_CACHE_DIR`, `DISABLE_TOXICITY_MODEL` | Optional: where the toxicity model files are kept (default `.models/`), or `1` to skip loading it |

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app and simulator |
| `npm start` | Same, in production mode (needs `npm run build` first) |
| `npm test` | Run all tests |
| `npm run seed` | Create tables, the demo match and the first admin (safe to repeat) |
| `npm run models` | Download the toxicity model (also done by `npm run build`; never fails the build) |
| `RUN_MODEL_TESTS=1 npm test` | Also run the tests that use the real toxicity model (needs the download), including a 75-message test set that must not wrongly block any normal message |
| `npm run migrate` | Create or update the tables only |
| `node scripts/make-icons.mjs` | Redraw the app icons in `public/icons/` |

## API

Errors always look like `{ "error": "message" }`.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /api/health` | anyone | `{ "status": "ok" }`. Tiny on purpose, hosts ping it constantly |
| `GET /api/ready` | anyone | Also checks the database (503 if it is unreachable) |
| `POST /api/auth/signup` `{email,password,name}` | anyone | Always creates a `fan`. A `role` in the body is ignored |
| `POST /api/auth/login` `{email,password}` | anyone | `{ token, user }` |
| `POST /api/auth/google` `{credential}` | anyone | Verifies Google's signed token, returns `{ token, user }` |
| `GET /api/auth/me` | logged in | The current user |
| `GET /api/users`, `POST /api/users/:id/role` `{role}` | admin | Promote or demote. The last admin cannot be demoted |
| `GET /api/matches` | anyone | Matches with a short live score |
| `GET /api/matches/:id` | anyone | Scoreboard, recent balls and `lastSeq`: everything for the first draw |
| `GET /api/matches/:id/balls?since=<seq>` | anyone | Every ball after `seq`, oldest first |
| `POST /api/matches/:id/simulate` `{balls?}` | admin | Bowl 1 to 60 balls right now |
| `POST /api/matches/:id/predictions` `{innings,over,bucket}` | logged in | Guess an over's runs: `0-5`, `6-10` or `11+`. Overs count from 0. 201, or 409 if already guessed or the over has started |
| `GET /api/matches/:id/predictions` | logged in | My own guesses and their points |
| `GET /api/matches/:id/leaderboard?limit=` | anyone | `{ leaderboard: [{ rank, userId, name, points, scored, predictions }] }`, names only, no emails |
| `POST /api/matches/:id/chat` `{text}` | logged in | 201 `{ message }`. 429 past 5 messages per 10 s (with `Retry-After`), 422 if abusive (always, even for a muted fan), 403 with `Retry-After` if the fan is muted for repeated abuse, 400 if empty or over 500 characters |
| `GET /api/matches/:id/chat?limit=` | anyone | The latest messages, oldest first |
| `POST /api/matches/:id/ask` `{question}` | anyone | `{ answer, intent, answered }`. 200 even when it cannot answer (`answered: false`, "I can't answer that..."). 429 past 20 questions a minute |
| `GET /api/push/key` | anyone | `{ publicKey }`: the key browsers need to sign up for wicket alerts, or `null` when alerts are not set up |
| `POST /api/matches/:id/push` `{subscription}` | logged in | Turn on wicket alerts for this browser (the object from `pushManager.subscribe()`). Only real browser push services are accepted (Google, Mozilla, Microsoft, Apple), at most 10 devices per fan per match. 503 if the server has no push keys |
| `DELETE /api/matches/:id/push` `{endpoint}`, `GET ...?endpoint=` | logged in | Turn them off, or `{ following }` for this browser |
| `GET /api/matches/:id/summary?innings=` | anyone | Recap of a finished innings: `{ summary: { team, runs, wickets, overs, result, highlights: [3 lines], text, source } }`. Without `innings`, the latest finished one. 404 if none, 409 if still being played |

### WebSocket

`ws://<host>/ws?matchId=<id>&since=<seq>` (use `wss://` on https). `since` is the last ball the fan already has (default 0).
Balls are JSON: `{ "type": "ball", "seq": 42, "matchId": "demo", ... }`, with `seq` always increasing by exactly 1.
Two other message types share the line, and they carry no `seq`, so a client that only wants balls can skip anything whose `type` is not `"ball"`:
`{ "type": "chat", "id", "name", "text", "createdAt", ... }` when someone posts, `{ "type": "leaderboard", "leaderboard": [top 10] }` when an over has been scored, and `{ "type": "commentary", "seq", "commentary" }` when the AI has improved the line of a ball that went out a moment ago, and `{ "type": "chat_deleted", "matchId", "id" }` when a message that was let through is found abusive on a second look and removed.
Bad requests are refused before connecting: 400 (bad `matchId` or `since`), 404 (unknown match).

## How it works

**Sequence numbers.** Every ball is saved with the next `seq` for its match (1, 2, 3, ...). The pair `(match, seq)` is unique in the database,
so if two writers race, one is refused. There are never duplicates or gaps, and the number never goes backwards, even across innings.

**Fan-out.** The simulator saves a ball, then announces it. The hub (`src/server/realtime/hub.ts`) turns it into JSON once and
writes the same text to every open connection for that match. A ball is only announced after it is stored, so a fan is never told about a ball that does not exist.

**Reconnecting.** A phone remembers the last `seq` it saw and connects with `since=<that seq>`. The server first registers the
connection, then replays every stored ball after `since` in order. Live balls that arrive during the replay wait in a queue and are
sent right after, skipping any already sent. If the hub ever sees a skipped number it replays the gap before sending anything newer.
The phone does the same check, and reconnects if a ball arrives out of order. Retries back off (1s, 2s, 4s, up to 8s) with a random
extra, so thousands of phones do not return at the same instant. While the live line is down the screen also asks over plain HTTP as a backup.

**Silent failures on the phone.** A connection can die without any goodbye (a tunnel, a vanished router) and a browser may take minutes
to notice. If no ball has arrived for 10 seconds, the phone asks over plain HTTP. If that fails, or finds balls the live line never delivered,
it throws the connection away and reconnects from its last `seq`. A connection attempt that has not opened in 8 seconds is abandoned and retried.

**Slow or silent phones (server side).** The hub pings every 30 seconds and drops connections that do not answer. A phone that falls more than
1 MB behind is dropped too; it reconnects and replays, rather than slowing everyone else down.

**Predictions.** A fan guesses the runs of an over before it starts. The rules live in `src/lib/predictions.ts` (plain functions, no database).
An over is locked the moment its first ball is saved, and the server enforces that in the same SQL statement that saves the guess, so a guess can never slip in after the ball.
The database's unique rule (fan, match, innings, over) allows one guess per fan per over. When the 6th legal ball of an over is saved, the runs in that over (bat runs plus extras) pick the bucket;
the right bucket earns 10 points, the neighbouring bucket 3, otherwise 0. Only guesses without points are touched, so scoring twice is harmless. If an innings ends early, guesses for overs that will never be bowled are closed with 0 points.
The leaderboard is just the sum of points per fan, and a fresh top 10 is pushed to every fan when an over is scored. Scoring runs after the ball is announced and can never stop the match.
The demo match plays game after game, so the leaderboard and the chat belong to one game: each new game starts with an empty
board and an empty chat (each message stores the innings it was sent in), and an open page clears both the moment the first
ball of the new game arrives. When old games are cleared from the database, their predictions and messages go with them.

**Chat.** A message goes through, in order: login (401), rate limit (429), format (400), moderation (422), then it is saved and pushed to everyone watching the match.
The rate limiter (`src/server/chat/rateLimit.ts`) remembers each fan's last allowed messages and refuses a 6th within 10 seconds. It sits behind a small interface so a shared store (Redis) can replace the in-memory one when the app runs on several servers.
Moderation (`src/server/chat/moderation.ts`) is built to be fast for almost every message and to keep the 422 promise even when the AI is down. A refused message is never saved or shown to anyone. In order:

1. **Word list** (under 1 ms). Understands spellings like `f*ck`, `sh1t`, `f u c k`, `fuuuck`; blocks mild insults ("idiot") only when aimed at someone ("you idiot"); blocks wishing harm on a person ("god should make him handicapped"); and joins a fan's last few messages so abuse split into pieces is caught.
2. **Decision cache**: the same text seen in the last 60 seconds reuses its verdict, so a copy-paste flood costs nothing.
3. **Toxicity model** (MiniLM, about 23 MB, a few milliseconds, loaded in the background). A score of 0.90 or more blocks; under 0.40 allows; in between the message is "unsure". The 0.90 bar was chosen on a 75-message test set: at 0.85 the model wrongly blocked normal fan anger ("What a stupid shot, he should have left that").
4. **Language model, only for unsure messages** (Groq first, then Gemini). It gets the message plus the last few chat lines and must reply in strict JSON. It has 1.2 seconds. Several unsure messages arriving together are sent in one request (up to 20). Each fan may use it at most once every 30 seconds, and not at all after a recent block, so one person cannot drain the free quota.
5. **When there is no answer** (no key, quota used up, too slow): unsure messages scoring 0.75 or more are blocked; lower ones are posted and checked again in the background when the budget allows. If that second look finds abuse, the message is deleted and every fan gets `chat_deleted`.

Each block is a strike. Five strikes in 10 minutes mute the fan for 60 seconds (403 for their normal messages; abuse still gets 422). Every language-model decision is logged in `moderation_reviews`, with a flag when it disagrees with the toxicity model, as material for improving the rules later.
A test fires 50 fans' worth of chat (40 normal, 10 abusive) at a fake language model with a tiny quota and checks that nothing is slow, the quota is respected, and abuse still gets 422 after the quota is gone.

**Commentary.** Every ball is saved with a built-in line written from that ball's own row (`src/lib/commentary.ts`), so the line is there the instant the ball goes out and the live feed never waits for an AI.
For notable balls (wickets, boundaries, the last ball of an over) a language model is then asked, in the background, for a nicer line. It is shown only if it passes checks: one short line (asked for at most 12 words; over 14 words or 100 characters it is thrown away, never cut), no numbers at all, and no contradiction of the ball
(it cannot call a dot ball a six, or announce a wicket that did not happen). If it does, the new line is saved and pushed to everyone as a `commentary` message. Only notable balls are sent to the model, and only while at least one fan has the match open: nobody watching, no AI calls.
Commentary uses its own model (Gemini first, then Groq's Qwen), separate from chat moderation's, and per-minute and per-day budgets plus a circuit breaker per model
(`src/server/ai/llm.ts`) protect each free quota, because the demo match never stops.

**Ask the match: how the AI is stopped from inventing stats.** The answer is never written by an AI. The question is sorted into one of a fixed list of kinds (score, top scorer, wickets, run rate, last over, ...) by keyword rules.
The facts for that kind are worked out from the stored balls (`src/lib/cricket/stats.ts`) and put into a sentence template, so every number comes from the database. If the rules cannot place a rephrased question, a model may pick the kind from the same fixed list;
its reply is checked against the list and against the real player names, and it only chooses WHICH facts to look up, never what they are. Questions about the future ("who will win?"), about things outside the data, or about somebody who is not in this match
get "I can't answer that" instead of a guess; a question about an absent player is not answered with the team score.

**Innings summary.** The three highlights (top batter, best bowler, most expensive over, with fallbacks) and the score line are computed from the balls. A model may turn them into a short paragraph,
but only from that text, and the paragraph is thrown away if it contains any number that is not in the facts. Finished innings never change, so each summary is made once and remembered.

**The scoreboard is derived, never stored.** Runs, wickets, overs and run rate are calculated from the stored balls
(`src/lib/cricket/`), the same code on the server and in the browser. Overs count legal balls only: wides and no-balls add runs but are not one of the six.
Because nothing is held in memory, a server restart loses nothing.

**The demo match loops.** When a game's two innings end, the next ball starts a new game (innings 3, 4, ...) with the sequence numbers continuing.

**Roles are enforced on the server.** The JWT carries the role, but admin routes re-read the role from the database,
so a demoted admin loses power immediately even with an old token.

**Offline scorecard (PWA).** The app can be installed to a phone's home screen (`src/app/manifest.ts`, icons drawn by `scripts/make-icons.mjs`).
A service worker (`public/sw.js`, production builds only) keeps a copy of the pages, scripts and public match data a fan has opened, so with no network
the match page still shows the last scorecard, leaderboard, summary and chat, with an "offline" banner; a page never opened shows a small offline page.
It never stores anything sent with a login token, any POST, or the live catch-up (`balls?since=`), which must fail for real when offline so the connection
knows to reconnect. When the network returns, the live line reconnects and fills in every missed ball as usual.

**Wicket alerts (web push).** A logged-in fan taps "Wicket alerts" on the match page; the browser asks permission and signs up with its own push service
(Google, Mozilla, Microsoft or Apple), and we store that address in `push_subscriptions`. When the simulator saves a wicket, it announces the ball first,
then in the background sends an encrypted message (signed with our VAPID keys) to each follower, 20 at a time. The message lives for 60 seconds at most
(a late wicket is no use) and a newer wicket replaces an undelivered one. The service worker shows it as a notification, unless the fan is already looking
at that match; tapping it opens the match. Addresses the push service says are gone (404/410) are deleted. We only ever send to the known push services,
so nobody can make the server call an address of their choosing. On iPhone, web push works only after "Add to Home Screen", and the button says so.

**Voice "Ask the match".** Where the browser has speech recognition (Chrome, Edge, Safari; not Firefox, which simply shows no microphone), a microphone
button listens for one question, shows the words as they are heard, and asks it when you stop. The answer is shown as text, like a typed question; reading it aloud was tried and dropped, because
a robotic voice over a live match felt worse than reading. Nothing extra is installed and no key is needed; the answer comes from the same data-only Ask as typed questions.

## What breaks first at 100,000 fans

Today everything runs as one server process. In the order things would give way:

1. **Open connections on one server.** Each fan holds a WebSocket. One Node process can hold tens of thousands, but memory, file handles and the time to write each ball to every socket grow with every fan. Fix: run several servers behind the load balancer and share announcements between them through Redis publish/subscribe, so a ball saved by one server reaches fans on all of them. The hub already receives balls through one doorway (`publishBall`), which is where Redis plugs in.
2. **Everyone reconnecting at once.** After a deploy or a network blip, every phone asks for its missed balls together. Retries already back off with a random delay; at this size the replay would also read from a cache of recent balls instead of the database.
3. **The database.** Every page open reads the snapshot, and every chat message and prediction is a write. Fix: cache the snapshot and leaderboard for a second or two (they are the same for everyone), add read replicas, and batch leaderboard updates.
4. **Per-server state.** The chat rate limit lives in each server's memory, so with two servers a fan could send 5 messages to each. It sits behind an interface (`RateLimiter`) so a Redis counter can replace it. The simulator must run on only one server (or hold a database lock), or two servers would bowl the same ball; the unique `(match, seq)` rule already refuses the duplicate.
5. **AI quotas.** Commentary is made once per ball, never per fan, and Ask the match answers from the data without a model. Only the optional model calls would need a paid quota.

## Project layout

```
server.ts                 starts Next.js + the simulator + the WebSocket
scripts/                  migrate and seed
src/app/                  screens and API routes
src/components/           UI pieces
src/lib/cricket/          scorecard maths, shared by server and browser (no database code)
src/server/auth/          passwords, tokens, roles, Google check
src/server/matches/       match and ball queries
src/server/simulator/     ball generator, service and the 3-second loop
src/server/realtime/      WebSocket hub and the "ball was saved" announcement
src/server/predictions/   saving guesses, scoring overs, the leaderboard
src/server/chat/          rate limiter, moderation layers, chat messages
src/server/ai/            language-model client, toxicity model, commentary, ask the match, summaries
src/lib/commentary.ts     the built-in commentary line for a ball
src/lib/predictions.ts    prediction rules (buckets, points, which over is open)
src/lib/liveMatch.ts      the phone side: connect, catch up, retry
public/sw.js              the offline helper (service worker), which also shows wicket alerts
src/server/push/          wicket alerts: push keys, allowed push services, followers, the sender
src/lib/voice.ts          voice Ask: speech recognition
src/server/db/            connection and table definitions
tests/                    contract and unit tests
```
