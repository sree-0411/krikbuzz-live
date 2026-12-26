"use client";

import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import { computeScoreboard } from "@/lib/cricket/scoreboard";
import { mergeBalls } from "@/lib/cricket/merge";
import { buildScorecard, gameOf } from "@/lib/cricket/scorecard";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import type { ChatMessage, LeaderboardEntry } from "@/lib/events";
import { LiveMatchConnection, type LiveStatus } from "@/lib/liveMatch";
import { nextOpenOver } from "@/lib/predictions";
import { useOnline } from "@/lib/useOnline";
import { ChatPanel } from "./ChatPanel";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { PredictionsPanel } from "./PredictionsPanel";
import { SimulatePanel } from "./SimulatePanel";
import { AskFab } from "./match/AskFab";
import { CommentaryTab } from "./match/CommentaryTab";
import { ScoreHeader } from "./match/ScoreHeader";
import { ScorecardTab } from "./match/ScorecardTab";
import { SummaryTab } from "./match/SummaryTab";
import { Tabs } from "./ui/Tabs";
import { Spinner } from "./ui/Spinner";

type ApiBall = Ball & { type: "ball"; matchId: string };
type MatchMeta = MatchInfo & { status: string };
interface Snapshot {
  match: MatchMeta;
  balls: ApiBall[];
  lastSeq: number;
}

type TabKey = "summary" | "scorecard" | "commentary";
const TABS: { key: TabKey; label: string }[] = [
  { key: "summary", label: "Summary" },
  { key: "scorecard", label: "Scorecard" },
  { key: "commentary", label: "Commentary" },
];
const isTab = (v: string): v is TabKey => TABS.some((t) => t.key === v);
const NOTICE_MS = 4000; // how long the "back online" message stays
const CHAT_KEPT = 100; // messages kept on screen
const RECENT_BALLS = 12; // balls in the "Recent" strip of the score header

// Adds messages to the chat without duplicates (a message can arrive both live and from the history).
function mergeChat(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-CHAT_KEPT);
}

export function MatchCentre({ id }: { id: string }) {
  const [data, setData] = useState<{ match: MatchMeta; balls: ApiBall[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [caughtUp, setCaughtUp] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0); // bump to try loading again
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [boardVersion, setBoardVersion] = useState(0); // bumps whenever new standings arrive
  const [chat, setChat] = useState<ChatMessage[] | null>(null);
  const [tab, setTab] = useState<TabKey>("summary");
  const online = useOnline();
  const connection = useRef<LiveMatchConnection | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;

    // 1. load the match once (scoreboard + recent balls + the last seq)
    // 2. open the live line, telling the server "my last ball was <lastSeq>"
    apiFetch<Snapshot>(`/api/matches/${id}`)
      .then((snap) => {
        if (cancelled) return;
        setData({ match: snap.match, balls: snap.balls });
        setLoadError(null);

        const live = new LiveMatchConnection({
          matchId: id,
          onBalls: (balls) => setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, balls) } : d)),
          onEvent: (event) => {
            if (event.type === "chat") setChat((list) => mergeChat(list ?? [], [event]));
            else if (event.type === "chat_deleted") setChat((list) => list?.filter((m) => m.id !== event.id) ?? list);
            else if (event.type === "commentary") {
              // the AI's nicer line for a ball we already show
              setData((d) =>
                d
                  ? {
                      ...d,
                      balls: d.balls.map((b) => (b.seq === event.seq ? { ...b, commentary: event.commentary } : b)),
                    }
                  : d,
              );
            } else {
              setLeaderboard(event.leaderboard);
              setBoardVersion((v) => v + 1); // the fan's own guesses get their points
            }
          },
          onStatus: (next, missed) => {
            setStatus(next);
            if (missed) {
              setCaughtUp(missed);
              clearTimeout(noticeTimer.current);
              noticeTimer.current = setTimeout(() => setCaughtUp(null), NOTICE_MS); // then it disappears
            } else if (next !== "live") {
              clearTimeout(noticeTimer.current);
              setCaughtUp(null);
            }
          },
        });
        connection.current = live;
        live.start(snap.lastSeq);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiClientError && err.status === 404 ? "We could not find this match." : err.message,
        );
      });

    return () => {
      cancelled = true;
      clearTimeout(noticeTimer.current);
      connection.current?.stop();
      connection.current = null;
    };
  }, [id, attempt]);

  // The open tab lives in the address (#scorecard), so a refresh or a shared link keeps it.
  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1);
      if (isTab(h)) setTab(h);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  function chooseTab(key: TabKey) {
    setTab(key);
    history.replaceState(null, "", `#${key}`);
  }

  // The leaderboard: loaded once, then kept fresh by "leaderboard" messages on the live line.
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${id}/leaderboard`)
      .then((r) => {
        if (cancelled) return;
        setLeaderboard(r.leaderboard);
        setBoardError(null);
      })
      .catch((err) => {
        if (!cancelled) setBoardError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Chat history: loaded when the line opens, and again after every reconnect so that
  // messages sent while this phone was offline are filled in (duplicates are merged by id).
  useEffect(() => {
    if (status !== "live") return;
    let cancelled = false;
    apiFetch<{ messages: ChatMessage[] }>(`/api/matches/${id}/chat`)
      .then((r) => {
        if (!cancelled) setChat((list) => mergeChat(list ?? [], r.messages));
      })
      .catch(() => {
        if (!cancelled) setChat((list) => list ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [id, status]);

  // Show balls an admin just bowled straight away. The live line delivers them too,
  // and duplicates are merged away by seq.
  function showBowled(newBalls: ApiBall[]) {
    if (newBalls.length > 0) setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, newBalls) } : d));
  }

  // The header's "Predict" and "Chat" buttons: bring that card into view and put the keyboard there.
  function jump(to: "predict" | "chat") {
    const section = document.getElementById(to === "predict" ? "predict-card" : "chat-card");
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    const target = section.querySelector<HTMLElement>(to === "predict" ? ".bucket:not(:disabled)" : "#chat-text");
    (target ?? section).focus({ preventScroll: true });
  }

  if (loadError) {
    return (
      <div className="card">
        <p className="alert" role="alert">
          {loadError}
        </p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLoadError(null);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="card">
        <Spinner label="Loading the match…" />
        <div className="skeleton" aria-hidden="true">
          <div className="skeleton-line wide" />
          <div className="skeleton-line" />
          <div className="skeleton-line" />
        </div>
      </div>
    );
  }

  const { match, balls } = data;
  const sb = computeScoreboard(match, balls);
  const { first } = gameOf(sb.innings);
  const gameBalls = balls.filter((b) => b.innings >= first); // only the game being played
  const card = buildScorecard(match, gameBalls);
  const recent = balls.filter((b) => b.innings === sb.innings).slice(-RECENT_BALLS);
  const open = match.status === "live" ? nextOpenOver(match, balls) : null;

  return (
    <div className="match-page">
      <div aria-live="polite">
        {!online && (
          <p className="alert" role="status">
            You are offline. Showing the last saved scorecard; it updates by itself when you are back online.
          </p>
        )}
        {online && status === "reconnecting" && (
          <p className="alert" role="status">
            Connection lost. Reconnecting… we will fill in every ball you missed.
          </p>
        )}
        {caughtUp !== null && status === "live" && (
          <p className="notice" role="status">
            Back online. Filled in {caughtUp} missed {caughtUp === 1 ? "ball" : "balls"}.
          </p>
        )}
      </div>

      <ScoreHeader
        match={match}
        status={match.status}
        online={online}
        liveStatus={status}
        sb={sb}
        card={card}
        recent={recent}
        hasBalls={gameBalls.length > 0}
        predictOver={open ? open.over + 1 : null}
        onJump={jump}
      />

      {/* the match itself: one view at a time, its cards side by side */}
      <div className="match-board">
        <div className="tabs-bar">
          <Tabs tabs={TABS} active={tab} onChange={chooseTab} idPrefix="match" label="Match views" />
        </div>
        {TABS.map((t) => (
          <div
            key={t.key}
            role="tabpanel"
            id={`match-panel-${t.key}`}
            aria-labelledby={`match-tab-${t.key}`}
            hidden={t.key !== tab}
            tabIndex={0}
            className="tab-panel"
          >
            {t.key === tab &&
              (t.key === "summary" ? (
                <SummaryTab match={match} balls={gameBalls} sb={sb} card={card} />
              ) : t.key === "scorecard" ? (
                <ScorecardTab match={match} card={card} />
              ) : (
                <CommentaryTab match={match} balls={gameBalls} card={card} currentInnings={sb.innings} />
              ))}
          </div>
        ))}
      </div>

      {/* below it, the fan side of the page: three cards of equal height, side by side */}
      <section className="play" aria-labelledby="play-heading">
        <div className="section-head">
          <h2 id="play-heading">Play along</h2>
          <p className="muted small">Guess the next over, climb the leaderboard and talk to other fans.</p>
        </div>
        <div className="play-grid">
          <PredictionsPanel match={match} balls={balls} refreshKey={boardVersion} />
          <LeaderboardPanel entries={leaderboard} error={boardError} />
          <ChatPanel
            matchId={match.id}
            messages={chat}
            onSent={(message) => setChat((list) => mergeChat(list ?? [], [message]))}
          />
        </div>
      </section>

      <SimulatePanel matchId={match.id} onBowled={showBowled} onDrop={(ms) => connection.current?.dropFor(ms)} />

      <AskFab matchId={match.id} />
    </div>
  );
}
