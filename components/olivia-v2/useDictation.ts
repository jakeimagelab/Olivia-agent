"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function recognitionConstructor() {
  if (typeof window === "undefined") return undefined;
  const scope = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

const ERROR_TEXT: Record<string, string> = {
  "not-allowed": "마이크 사용이 막혀 있어요. 브라우저 주소창에서 마이크를 허용해 주세요.",
  "service-not-allowed": "이 브라우저에서는 음성 입력을 쓸 수 없어요.",
  "audio-capture": "마이크를 찾지 못했어요.",
  "no-speech": "들린 말이 없었어요. 다시 눌러 말해 주세요.",
  network: "음성 인식에 연결하지 못했어요.",
};

/** 브라우저의 음성 인식으로 말한 내용을 입력창에 받아 적는다. 보내기는 사용자가 직접 누른다. */
export function useDictation(onText: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<Recognition | null>(null);
  const write = useRef(onText);
  write.current = onText;

  useEffect(() => {
    setSupported(Boolean(recognitionConstructor()));
    return () => active.current?.abort();
  }, []);

  const stop = useCallback(() => {
    // 멈춘 뒤 늦게 오는 결과가 이미 보낸 글을 다시 채우지 않게 연결부터 끊는다.
    const recognition = active.current;
    active.current = null;
    setListening(false);
    if (!recognition) return;
    recognition.onresult = null;
    recognition.stop();
  }, []);

  const start = useCallback((base: string) => {
    const Constructor = recognitionConstructor();
    if (!Constructor || active.current) return;
    const recognition = new Constructor();
    recognition.lang = "ko-KR";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = ({ results }) => {
      const spoken = Array.from(results, (result) => result[0]?.transcript ?? "").join("").trim();
      write.current([base.trim(), spoken].filter(Boolean).join(" "));
    };
    recognition.onerror = (event) => {
      if (event.error !== "aborted") setError(ERROR_TEXT[event.error] ?? "음성을 알아듣지 못했어요.");
    };
    recognition.onend = () => {
      if (active.current !== recognition) return;
      active.current = null;
      setListening(false);
    };
    setError("");
    try {
      recognition.start();
      active.current = recognition;
      setListening(true);
    } catch (startError) {
      console.error("[OLIVIA] 음성 입력 시작 실패", startError);
      setError("음성 입력을 시작하지 못했어요.");
    }
  }, []);

  return { supported, listening, error, start, stop };
}
