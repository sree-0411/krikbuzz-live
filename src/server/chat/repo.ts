import { getPool } from "../db/pool";
import { currentGameFirstInningsSql } from "../matches/repo";
import type { ChatMessage } from "@/lib/events";

interface Row {
  id: string; // BIGSERIAL comes back as text
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

const toMessage = (r: Row): ChatMessage => ({
  id: Number(r.id),
  matchId: r.match_id,
  userId: r.user_id,
  name: r.name,
  text: r.text,
  createdAt: r.created_at.toISOString(),
});

export async function insertMessage(matchId: string, userId: string, text: string): Promise<ChatMessage> {
  const { rows } = await getPool().query<Row>(
    `WITH m AS (
       INSERT INTO chat_messages (match_id, user_id, text, innings)
       VALUES ($1, $2, $3, COALESCE((SELECT MAX(innings) FROM balls WHERE match_id = $1), 1))
       RETURNING *
     )
     SELECT m.id, m.match_id, m.user_id, u.name, m.text, m.created_at FROM m JOIN users u ON u.id = m.user_id`,
    [matchId, userId, text],
  );
  return toMessage(rows[0]);
}

// The latest messages of the game being played, oldest first so they can be shown top to bottom.
// A new game starts with an empty chat.
export async function recentMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
  const { rows } = await getPool().query<Row>(
    `SELECT m.id, m.match_id, m.user_id, u.name, m.text, m.created_at
     FROM chat_messages m JOIN users u ON u.id = m.user_id
     WHERE m.match_id = $1 AND m.innings >= ${currentGameFirstInningsSql("$1")}
     ORDER BY m.id DESC LIMIT $2`,
    [matchId, limit],
  );
  return rows.reverse().map(toMessage);
}

// Removes a message (a background re-check found it abusive). Returns whether it existed.
export async function deleteMessage(matchId: string, id: number): Promise<boolean> {
  const { rowCount } = await getPool().query("DELETE FROM chat_messages WHERE match_id = $1 AND id = $2", [matchId, id]);
  return (rowCount ?? 0) > 0;
}
