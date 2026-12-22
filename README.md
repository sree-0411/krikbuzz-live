# Krikbuzz Live

A live cricket match centre: ball-by-ball scoreboard, predictions, fan chat and AI features.
There is no video. A ball simulator drives an always-live demo match (`demo`), one ball every 3 seconds, forever.

Live: https://krikbuzz-live-production-995cfa25.up.railway.app

## Status

| Area | State |
|---|---|
| M1 Auth and roles (email + password, Google sign-in, admin promotion) | Done |
| M2 Live feed and scorecard (sequenced balls, correct overs and run rate) | Done |
| M3 Realtime (WebSocket fan-out, reconnect replay) | Done |
| M4 Predictions and leaderboard | Done |
| M5 Fan chat, rate limit, moderation | Done with a word-list moderation layer. The AI model layers come next |
| M6 AI commentary and "Ask the match" | Planned |
| M7 Product quality (loading, empty, error states, keyboard and screen-reader basics) | In progress, built with each screen |

## Tech stack

- **Next.js 16** (React 19, TypeScript): screens and API routes
- **Custom Node server** (`server.ts`): runs Next.js, the ball simulator and the WebSocket hub (`ws`) in one process
- **Postgres**: users, matches, balls, predictions, chat
- **Auth**: bcrypt (salted) passwords, JWT bearer tokens, Google Identity Services
- **Tests**: Vitest, against a separate `krikbuzz_test` database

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

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app and simulator |
| `npm start` | Same, in production mode (needs `npm run build` first) |
| `npm test` | Run all tests |
| `npm run seed` | Create tables, the demo match and the first admin (safe to repeat) |
| `npm run migrate` | Create or update the tables only |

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
| `POST /api/matches/:id/chat` `{text}` | logged in | 201 `{ message }`. 429 past 5 messages per 10 s (with `Retry-After`), 422 if abusive, 400 if empty or over 500 characters |
| `GET /api/matches/:id/chat?limit=` | anyone | The latest messages, oldest first |

### WebSocket

`ws://<host>/ws?matchId=<id>&since=<seq>` (use `wss://` on https). `since` is the last ball the fan already has (default 0).
Balls are JSON: `{ "type": "ball", "seq": 42, "matchId": "demo", ... }`, with `seq` always increasing by exactly 1.
Two other message types share the line, and they carry no `seq`, so a client that only wants balls can skip anything whose `type` is not `"ball"`:
`{ "type": "chat", "id", "name", "text", "createdAt", ... }` when someone posts, and `{ "type": "leaderboard", "leaderboard": [top 10] }` when an over has been scored.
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

**Chat.** A message goes through, in order: login (401), rate limit (429), format (400), moderation (422), then it is saved and pushed to everyone watching the match.
The rate limiter (`src/server/chat/rateLimit.ts`) remembers each fan's last allowed messages and refuses a 6th within 10 seconds. It sits behind a small interface so a shared store (Redis) can replace the in-memory one when the app runs on several servers.
Moderation (`src/server/chat/moderation.ts`) runs a list of layers and stops at the first that objects; today there is one layer, a word list that understands spellings like `f*ck`, `sh1t`, `f u c k`, `fuuuck`, and that only blocks mild insults ("idiot") when aimed at someone ("you idiot").
A refused message is never saved or shown to anyone.

**The scoreboard is derived, never stored.** Runs, wickets, overs and run rate are calculated from the stored balls
(`src/lib/cricket/`), the same code on the server and in the browser. Overs count legal balls only: wides and no-balls add runs but are not one of the six.
Because nothing is held in memory, a server restart loses nothing.

**The demo match loops.** When a game's two innings end, the next ball starts a new game (innings 3, 4, ...) with the sequence numbers continuing.

**Roles are enforced on the server.** The JWT carries the role, but admin routes re-read the role from the database,
so a demoted admin loses power immediately even with an old token.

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
src/lib/predictions.ts    prediction rules (buckets, points, which over is open)
src/lib/liveMatch.ts      the phone side: connect, catch up, retry
src/server/db/            connection and table definitions
tests/                    contract and unit tests
```
