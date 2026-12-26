import { describe, expect, it } from "vitest";
import { recognizerClass, transcriptOf, voiceErrorMessage } from "@/lib/voice";
import { alertSupport, base64UrlToBytes } from "@/lib/push";

const result = (transcript: string, isFinal: boolean) => ({ isFinal, 0: { transcript } });

describe("voice Ask: hearing the question", () => {
  it("finds the browser's speech recognition under either name, or none", () => {
    class Std {}
    class Webkit {}
    expect(recognizerClass({ SpeechRecognition: Std })).toBe(Std);
    expect(recognizerClass({ webkitSpeechRecognition: Webkit })).toBe(Webkit);
    expect(recognizerClass({})).toBeNull(); // Firefox: no microphone button
    expect(recognizerClass(undefined)).toBeNull(); // on the server
  });

  it("joins what was heard, and is final only when every part is", () => {
    expect(transcriptOf([result("who is the ", true), result(" top  scorer", false)])).toEqual({ text: "who is the top scorer", final: false });
    expect(transcriptOf([result("who is the ", true), result("top scorer", true)])).toEqual({ text: "who is the top scorer", final: true });
    expect(transcriptOf([])).toEqual({ text: "", final: false });
  });

  it("explains each way listening can fail in plain words", () => {
    expect(voiceErrorMessage("not-allowed")).toMatch(/blocked/);
    expect(voiceErrorMessage("no-speech")).toMatch(/Didn't hear/);
    expect(voiceErrorMessage("audio-capture")).toMatch(/No microphone/);
    expect(voiceErrorMessage("aborted")).toBeNull(); // the fan stopped it: nothing to say
    expect(voiceErrorMessage("something-new")).toMatch(/type your question/);
  });
});

describe("wicket alerts: can this browser get them?", () => {
  const env = (over: Partial<Parameters<typeof alertSupport>[0]>) => ({
    userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile",
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    standalone: false,
    ...over,
  });

  it("works on Android Chrome and desktop browsers", () => {
    expect(alertSupport(env({}))).toBe("ok");
  });

  it("asks iPhone users to add the site to the home screen first", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1";
    expect(alertSupport(env({ userAgent: iphone, hasPushManager: false, hasNotification: false }))).toBe("ios-install");
    // opened from the home screen, iOS does offer push
    expect(alertSupport(env({ userAgent: iphone, standalone: true }))).toBe("ok");
  });

  it("hides the button where push is missing altogether", () => {
    expect(alertSupport(env({ hasPushManager: false }))).toBe("unsupported");
  });

  it("turns the server's base64url key into raw bytes", () => {
    expect([...base64UrlToBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
    expect(base64UrlToBytes("BPubKeyForTests").length).toBeGreaterThan(0);
  });
});
