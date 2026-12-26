// All database tables. Safe to run many times (IF NOT EXISTS).
export const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  password_hash TEXT,                       -- empty for Google-only accounts
  google_id     TEXT UNIQUE,                -- filled when someone signs in with Google
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One account per email, ignoring upper/lower case
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

CREATE TABLE IF NOT EXISTS matches (
  id          TEXT PRIMARY KEY,             -- e.g. 'demo'
  team_a      TEXT NOT NULL,
  team_b      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
  overs_limit INT  NOT NULL DEFAULT 20,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- the demo match keeps playing new games forever; other matches stop after two innings
ALTER TABLE matches ADD COLUMN IF NOT EXISTS looping BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS balls (
  match_id     TEXT NOT NULL REFERENCES matches(id),
  seq          INT  NOT NULL,               -- 1, 2, 3 ... per match. Used for replay.
  innings      INT  NOT NULL,
  over         INT  NOT NULL,               -- 0-based over number
  ball_in_over INT  NOT NULL,               -- counts legal balls only (1-6), 0 for an extra before the first legal ball
  batsman      TEXT NOT NULL,
  bowler       TEXT NOT NULL,
  runs         INT  NOT NULL DEFAULT 0,     -- runs off the bat
  extra_type   TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  extra_runs   INT  NOT NULL DEFAULT 0,
  is_legal     BOOLEAN NOT NULL DEFAULT true,
  is_wicket    BOOLEAN NOT NULL DEFAULT false,
  wicket_kind  TEXT,
  commentary   TEXT,                        -- filled in later by the AI
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);

CREATE TABLE IF NOT EXISTS predictions (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id),
  match_id   TEXT NOT NULL REFERENCES matches(id),
  innings    INT  NOT NULL,
  over       INT  NOT NULL,
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points     INT,                           -- empty until the over is finished
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- the database itself blocks a second guess for the same over
  UNIQUE (user_id, match_id, innings, over)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    UUID NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, id);
-- the innings being played when the message was sent, so each new game starts with an empty chat
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS innings INT;

-- Every decision the language model made on a message the toxicity model was unsure about, with the
-- model's score next to it. Where they disagree is the data for retraining the small model later.
CREATE TABLE IF NOT EXISTS moderation_reviews (
  id          BIGSERIAL PRIMARY KEY,
  match_id    TEXT,
  user_id     UUID,
  text        TEXT NOT NULL,
  model_score REAL NOT NULL,
  ai_label    TEXT NOT NULL,           -- abuse | allow
  ai_target   TEXT,                    -- play | person | group | none
  source      TEXT NOT NULL,           -- live | recheck
  disagrees   BOOLEAN NOT NULL,        -- the model leaned one way, the language model decided the other
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Phones and browsers that asked for a notification on every wicket in a match (web push).
-- endpoint is the push service's address for that browser; p256dh and auth are its keys,
-- used to encrypt the message so only that browser can read it.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         BIGSERIAL PRIMARY KEY,
  endpoint   TEXT NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (endpoint, match_id)
);
CREATE INDEX IF NOT EXISTS push_match_idx ON push_subscriptions (match_id);
`;
