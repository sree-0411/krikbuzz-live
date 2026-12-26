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
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useOnline } from "@/lib/useOnline";
import { useAuth } from "./AuthProvider";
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

type TabKey = "summary" | "scorecard" | "commentary" | "chat";
// Chat is a fourth tab on wide screens; on phones and tablets it is a sheet from the Chat button instead.
const TABS: { key: TabKey; label: string }[] = [
  { key: "summary", label: "Summary" },
  { key: "scorecard", label: "Scorecard" },
  { key: "commentary", label: "Commentary" },
  { key: "chat", label: "Chat" },
];
const isTab = (v: string): v is TabKey => TABS.some((t) => t.key === v);
const NOTICE_MS = 4000; // how long the "back online" message stays
const CHAT_KEPT = 100; // messages kept on screen
const RECENT_BALLS = 12; // balls in the "Recent" strip of the score header
const WIDE = "(min-width: 1100px)"; // the same width as in globals.css: chat as a tab, not a sheet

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
  const [watchers, setWatchers] = useState<number | null>(null);
  const [chatOpen, setChatOpen] = useState(false); // the chat sheet on phones and tablets
  const [unread, setUnread] = useState(0); // chat messages from others that arrived while the chat was out of sight
  const [chatOnScreen, setChatOnScreen] = useState(false); // wide screens: is the chat tab open and on screen?
  const online = useOnline();
  const wide = useMediaQuery(WIDE);
  const { user } = useAuth();
  const chatInView = useRef(false); // read by the live line's callbacks, which outlive any one render
  const myId = useRef<string | null>(null);
  const chatInput = useRef<HTMLInputElement>(null);
  const chatButton = useRef<HTMLButtonElement>(null);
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
          presence: true, // ask for the "N watching" count too
          onBalls: (balls) => setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, balls) } : d)),
          onEvent: (event) => {
            if (event.type === "chat") {
              setChat((list) => mergeChat(list ?? [], [event]));
              if (!chatInView.current && event.userId !== myId.current) setUnread((n) => n + 1);
            } else if (event.type === "presence") setWatchers(event.watchers);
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
            } else if (event.type === "leaderboard") {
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

  // The live line's callbacks read these, so keep them in step with the screen after every render.
  useEffect(() => {
    chatInView.current = wide ? chatOnScreen : chatOpen;
    myId.current = user?.id ?? null;
  });

  // Wide screens: the chat is a tab, so it is out of sight while another tab is open or the page is
  // scrolled away. Watch whether it is on screen; seeing it clears the new-message count.
  const ready = data !== null;
  useEffect(() => {
    const card = document.getElementById("chat-card");
    if (!wide || !ready || !card) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        setChatOnScreen(entry.isIntersecting);
        if (entry.isIntersecting) setUnread(0);
      },
      { threshold: 0.3 },
    );
    io.observe(card);
    return () => io.disconnect();
  }, [wide, ready]);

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

  // The game being played (the demo match plays game after game). The leaderboard and the chat belong
  // to one game, so when a new game starts both are cleared here and loaded again below.
  const lastInnings = data?.balls.at(-1)?.innings;
  const game = lastInnings === undefined ? null : gameOf(lastInnings).game;
  const [shownGame, setShownGame] = useState<number | null>(null);
  if (game !== null && game !== shownGame) {
    // adjusting state while rendering (React's pattern for "reset when a value changes")
    setShownGame(game);
    if (shownGame !== null) {
      setChat([]);
      setLeaderboard([]);
      setUnread(0);
      setBoardVersion((v) => v + 1); // the fan's own guesses list refreshes too
    }
  }

  // The leaderboard: loaded at the start of each game, then kept fresh by "leaderboard" messages.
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
  }, [id, shownGame]);

  // Chat history: loaded when the line opens, again after every reconnect so that messages sent
  // while this phone was offline are filled in (duplicates are merged by id), and for each new game.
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
  }, [id, status, shownGame]);

  // Show balls an admin just bowled straight away. The live line delivers them too,
  // and duplicates are merged away by seq.
  function showBowled(newBalls: ApiBall[]) {
    if (newBalls.length > 0) setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, newBalls) } : d));
  }

  function openChat() {
    setUnread(0);
    if (wide) {
      // the chat is a tab: open it, bring it into view and put the keyboard there
      chooseTab("chat");
      requestAnimationFrame(() => document.querySelector(".tabs-bar")?.scrollIntoView({ block: "start" }));
    } else setChatOpen(true);
    // after the sheet has started to open, so the field can take focus
    requestAnimationFrame(() =>
      (chatInput.current ?? document.getElementById("chat-card"))?.focus({ preventScroll: true }),
    );
  }

  function closeChat() {
    setChatOpen(false);
    chatButton.current?.focus();
  }

  // The header's "Predict" and "Chat" buttons.
  function jump(to: "predict" | "chat") {
    if (to === "chat") return openChat();
    const section = document.getElementById("predict-card");
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    (section.querySelector<HTMLElement>(".bucket:not(:disabled)") ?? section).focus({ preventScroll: true });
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
  const tabs = wide
    ? TABS.map((t) => (t.key === "chat" ? { ...t, badge: unread } : t))
    : TABS.filter((t) => t.key !== "chat");
  const shown: TabKey = tab === "chat" && !wide ? "summary" : tab; // a #chat link on a phone opens the match
  const lastMsg = chat?.at(-1);
  const latestChat = lastMsg
    ? { id: lastMsg.id, name: lastMsg.userId === user?.id ? "You" : lastMsg.name, text: lastMsg.text }
    : null;

  // One chat, shown in the Chat tab on wide screens or in the slide-up sheet on smaller ones.
  const chatPanel = (
    <ChatPanel
      matchId={match.id}
      messages={chat}
      onSent={(message) => setChat((list) => mergeChat(list ?? [], [message]))}
      watchers={watchers}
      onClose={wide ? undefined : closeChat}
      inputRef={chatInput}
    />
  );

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
        unread={unread}
        latestChat={latestChat}
      />

      {/* the match itself: one view at a time, its cards side by side */}
      <div className="match-board">
        <div className="tabs-bar">
          <Tabs tabs={tabs} active={shown} onChange={chooseTab} idPrefix="match" label="Match views" />
        </div>
        {tabs.map((t) => (
          <div
            key={t.key}
            role="tabpanel"
            id={`match-panel-${t.key}`}
            aria-labelledby={`match-tab-${t.key}`}
            hidden={t.key !== shown}
            tabIndex={0}
            className="tab-panel"
          >
            {/* the chat stays mounted while hidden, so a half-typed message survives switching tabs */}
            {t.key === "chat" ? (
              <ChatTab>{chatPanel}</ChatTab>
            ) : (
              t.key === shown &&
              (t.key === "summary" ? (
                <SummaryTab match={match} balls={gameBalls} sb={sb} card={card} />
              ) : t.key === "scorecard" ? (
                <ScorecardTab match={match} card={card} />
              ) : (
                <CommentaryTab match={match} balls={gameBalls} card={card} currentInnings={sb.innings} />
              ))
            )}
          </div>
        ))}
      </div>

      {/* the fan side: predict and leaderboard side by side, the same height */}
      <section className="play" aria-labelledby="play-heading">
        <div className="section-head">
          <h2 id="play-heading">Play along</h2>
          <p className="muted small">Guess the next over and climb the leaderboard. Every new game starts a fresh board.</p>
        </div>
        <div className="play-grid">
          <PredictionsPanel match={match} balls={balls} refreshKey={boardVersion} />
          <LeaderboardPanel entries={leaderboard} error={boardError} />
        </div>
      </section>
      {!wide && (
        <aside
          className={`chat-dock${chatOpen ? " open" : ""}`}
          aria-label="Match chat"
          inert={!chatOpen}
          onKeyDown={(e) => {
            if (e.key === "Escape" && chatOpen) closeChat();
          }}
        >
          {chatPanel}
        </aside>
      )}
      {chatOpen && !wide && <div className="sheet-backdrop" aria-hidden="true" onClick={closeChat} />}

      <SimulatePanel matchId={match.id} onBowled={showBowled} onDrop={(ms) => connection.current?.dropFor(ms)} />

      {/* bottom right: Chat (phones and tablets only) and Ask the match */}
      <div className="dock">
        <button ref={chatButton} type="button" className="chat-fab" aria-expanded={chatOpen} onClick={openChat}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d="M4 5h16v10H9l-5 4V5z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          </svg>
          <span className="fab-label">Chat</span>
          {unread > 0 && (
            <span className="count-badge">
              {unread > 99 ? "99+" : unread}
              <span className="sr-only"> new {unread === 1 ? "message" : "messages"}</span>
            </span>
          )}
        </button>
        <AskFab matchId={match.id} />
      </div>
    </div>
  );
}

// The Chat tab: the conversation, with the house rules beside it.
function ChatTab({ children }: { children: React.ReactNode }) {
  return (
    <div className="chat-tab">
      {children}
      <section className="card chat-rules" aria-labelledby="chat-rules-heading">
        <h2 id="chat-rules-heading">Chat rules</h2>
        <ul>
          <li>Up to 5 messages every 10 seconds.</li>
          <li>The chat starts fresh with every new game.</li>
          <li>Abuse, threats and hate are blocked before anyone sees them.</li>
          <li>Repeated abuse mutes you for a minute.</li>
          <li>Talk cricket, cheer your side, keep it friendly.</li>
        </ul>
        <p className="muted small">Ask the match (bottom right) answers questions about the score.</p>
      </section>
    </div>
  );
}
