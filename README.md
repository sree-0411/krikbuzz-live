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
| M4 Predictions and leaderboard | Planned |
| M5 Fan chat, rate limit, moderation | Planned |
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

### WebSocket

`ws://<host>/ws?matchId=<id>&since=<seq>` (use `wss://` on https). `since` is the last ball the fan already has (default 0).
Every message is one ball as JSON: `{ "type": "ball", "seq": 42, "matchId": "demo", ... }`, with `seq` always increasing by exactly 1.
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
src/lib/liveMatch.ts      the phone side: connect, catch up, retry
src/server/db/            connection and table definitions
tests/                    contract and unit tests
```
