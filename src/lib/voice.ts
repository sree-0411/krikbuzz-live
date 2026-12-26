// Speaking a question to "Ask the match", and hearing the answer. Uses the browser's own speech
// recognition (Chrome, Edge, Safari); nothing is installed and no key is needed. Firefox has none,
// so the microphone button is simply not shown there.

// The small part of the browser's SpeechRecognition we use.
export interface Recognizer {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognizerClass = new () => Recognizer;

export function recognizerClass(win: unknown = typeof window === "undefined" ? undefined : window): RecognizerClass | null {
  const w = win as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass } | undefined;
  return w?.SpeechRecognition ?? w?.webkitSpeechRecognition ?? null;
}

// Everything heard so far, and whether the speaker has finished.
export function transcriptOf(results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>): { text: string; final: boolean } {
  let text = "";
  let final = results.length > 0;
  for (let i = 0; i < results.length; i++) {
    text += results[i][0].transcript;
    if (!results[i].isFinal) final = false;
  }
  return { text: text.replace(/\s+/g, " ").trim(), final };
}

// A plain message for each way listening can fail; null for "nothing to tell the fan".
export function voiceErrorMessage(code: string): string | null {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone access is blocked. Allow it for this site in your browser settings.";
    case "no-speech":
      return "Didn't hear anything. Tap the microphone and ask again.";
    case "audio-capture":
      return "No microphone found.";
    case "network":
      return "Voice input needs an internet connection.";
    case "aborted":
      return null; // the fan stopped it themselves
    default:
      return "Couldn't understand that. Try again, or type your question.";
  }
}

// Reads an answer aloud. Returns false if this browser cannot speak.
export function speak(text: string, lang?: string): boolean {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  if (lang) u.lang = lang;
  u.rate = 1.05;
  window.speechSynthesis.speak(u);
  return true;
}

export function stopSpeaking() {
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}
