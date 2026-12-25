"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Mic } from "lucide-react";
import { useDictation } from "@/components/olivia-v2/useDictation";
import ui from "./MobileUi.module.css";

/** 둥근 입력칸과 52px 마이크. 말한 내용은 입력칸에 받아 적고, 보내기는 화살표로 한다. */
export function MobileInput({ value, onChange, onSubmit, placeholder, label, busy = false, busyReason = "앞의 답변이 끝나면 보낼 수 있어요", focusKey, autoListen = false }: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  placeholder: string;
  /** 보내기 버튼이 하는 일. 예: 일정 등록 */
  label: string;
  busy?: boolean;
  busyReason?: string;
  /** 값이 바뀌면 입력칸으로 커서를 옮긴다. */
  focusKey?: string | number;
  /** 열리자마자 듣기를 시작한다. */
  autoListen?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(onChange);
  const [noMic, setNoMic] = useState(false);
  const text = value.trim();

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    // 빈 칸은 재지 않는다. 화면이 막 열릴 때는 안내 글이 여러 줄로 재어져 칸이 커진다.
    if (!value) { element.style.height = "42px"; return; }
    element.style.height = "auto";
    element.style.height = `${Math.max(42, Math.min(element.scrollHeight, 110))}px`;
  }, [value]);
  useEffect(() => {
    if (!focusKey) return;
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, [focusKey]);

  const { start } = dictation;
  useEffect(() => { if (autoListen) start(""); }, [autoListen, start]);

  const submit = () => {
    if (!text || busy) return;
    dictation.stop();
    onSubmit(text);
  };
  const toggleMic = () => {
    if (!dictation.supported) { setNoMic(true); field.current?.focus(); return; }
    if (dictation.listening) dictation.stop();
    else dictation.start(value);
  };

  return <>
    {dictation.error || noMic ? <p className={ui.inputNote} role="alert">{dictation.error || "이 브라우저는 음성 입력을 지원하지 않아요. 키보드의 마이크로 말해 주세요."}</p>
      : busy && text ? <p className={ui.inputNote} role="status">{busyReason}</p> : null}
    <div className={ui.inputRow}>
      <div className={ui.inputBox}>
        <textarea ref={field} rows={1} value={value} aria-label={label}
          placeholder={dictation.listening ? "듣고 있어요. 말씀하세요…" : placeholder} onChange={(event) => onChange(event.target.value)} />
        {text ? <button type="button" className={ui.send} aria-label={label} disabled={busy} onClick={submit}><ArrowUp size={20} aria-hidden="true" /></button> : null}
      </div>
      <button type="button" className={ui.mic} aria-pressed={dictation.listening} aria-label={dictation.listening ? "음성 입력 멈추기" : "말로 입력하기"} onClick={toggleMic}>
        <Mic size={23} aria-hidden="true" />
      </button>
    </div>
  </>;
}

/** 화면 아래에 붙는 입력 자리. full이면 아래 탭이 없는 화면이다. */
export function MobileInputDock({ full, children }: { full?: boolean; children: ReactNode }) {
  return <div className={ui.inputDock} data-full={full || undefined}>{children}</div>;
}

/** 입력칸이 없는 화면에서도 바로 말할 수 있는 마이크. 누르면 듣기 시작하고, 보내면 홈 채팅으로 간다. */
export function MobileQuickMic({ onSend, busy }: { onSend: (text: string) => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return <button type="button" className={`${ui.mic} ${ui.quickMic}`} aria-label="올리비아에게 말하기" onClick={() => setOpen(true)}><Mic size={23} aria-hidden="true" /></button>;
  }
  const close = () => { setText(""); setOpen(false); };
  return <MobileInputDock>
    <div className={ui.chips}><button type="button" className={ui.chip} onClick={close}>닫기</button></div>
    <MobileInput autoListen value={text} onChange={setText} label="올리비아에게 보내기" placeholder="올리비아에게 말하기" busy={busy}
      onSubmit={(value) => { close(); onSend(value); }} />
  </MobileInputDock>;
}
