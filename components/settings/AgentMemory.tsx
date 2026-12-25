"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { formatRelativeTime } from "@/lib/person-select/format";
import { MAX_RULE_LENGTH, MEMORY_ORIGIN_LABEL, type MemoryRule } from "@/lib/olivia/memory/rules";
import { reasonOf } from "@/lib/olivia/mobile/request";
import { useAgentMemories } from "./useAgentMemories";
import styles from "./AgentMemory.module.css";

const UNDO_VISIBLE_MS = 10_000;
type Removed = { id: string; text: string; before: string | null; row: Record<string, unknown>; error?: string };

function originText(rule: MemoryRule) {
  if (rule.suggested) return "올리비아 제안 · 켜기 전까지는 쓰지 않아요";
  return `${MEMORY_ORIGIN_LABEL[rule.origin]} · ${formatRelativeTime(rule.createdAt)}`;
}

/** 올리비아가 기억하는 업무 규칙. 설정(PC)과 더보기 › 설정(모바일)이 함께 쓴다. */
export function AgentMemory({ surface = "desktop" }: { surface?: "desktop" | "mobile" }) {
  const memory = useAgentMemories();
  const [draft, setDraft] = useState("");
  const [addError, setAddError] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const [removed, setRemoved] = useState<Removed[]>([]);
  const timers = useRef(new Set<number>());
  useEffect(() => () => { for (const timer of timers.current) window.clearTimeout(timer); }, []);

  const rules = memory.rules;
  const busy = Boolean(memory.busyId);

  const add = async () => {
    setAddError("");
    try { await memory.add(draft); setDraft(""); } catch (error) { setAddError(reasonOf(error)); }
  };
  const onRow = async (id: string, run: () => Promise<unknown>) => {
    setRowError(null);
    try { await run(); return true; } catch (error) { setRowError({ id, text: reasonOf(error) }); return false; }
  };
  const save = async () => {
    if (editing && await onRow(editing.id, () => memory.edit(editing.id, editing.text))) setEditing(null);
  };
  const remove = (rule: MemoryRule) => onRow(rule.id, async () => {
    const before = rules?.[rules.findIndex(({ id }) => id === rule.id) + 1]?.id ?? null;
    const { removed: row } = await memory.remove(rule.id);
    setRemoved((current) => [...current.map((item) => item.before === rule.id ? { ...item, before } : item), { id: rule.id, text: rule.text, before, row }]);
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setRemoved((current) => current.filter((item) => item.id !== rule.id || item.error));
    }, UNDO_VISIBLE_MS);
    timers.current.add(timer);
  });
  const undo = async (item: Removed) => {
    try {
      await memory.restore(item.row);
      setRemoved((current) => current.filter(({ id }) => id !== item.id));
    } catch (error) {
      setRemoved((current) => current.map((entry) => entry.id === item.id ? { ...entry, error: reasonOf(error) } : entry));
    }
  };

  const strips = (before: string | null) => removed.filter((item) => item.before === before).map((item) => (
    <div key={`removed:${item.id}`} className={styles.undo} role="status">
      <span>{item.error || `지웠어요 — ${item.text}`}</span>
      <button type="button" disabled={busy} onClick={() => void undo(item)}>되돌리기</button>
      {item.error ? <button type="button" onClick={() => setRemoved((current) => current.filter(({ id }) => id !== item.id))}>닫기</button> : null}
    </div>
  ));
  // 띠가 붙어 있던 다음 줄이 다른 곳에서 지워졌으면 맨 아래에 보여준다.
  const known = new Set((rules ?? []).map(({ id }) => id));
  const strayStrips = removed.filter(({ before }) => before && !known.has(before)).map(({ before }) => before!);

  return <section className={styles.root} data-surface={surface} aria-label="올리비아 기억">
    {surface === "desktop" ? <header className={styles.head}>
      <h2>올리비아 기억</h2>
      <p>올리비아가 채팅에서 지키는 업무 규칙이에요. 끄거나 지우면 다음 말부터 쓰지 않아요.</p>
    </header> : null}
    <form className={styles.add} onSubmit={(event) => { event.preventDefault(); if (draft.trim() && !busy) void add(); }}>
      <input value={draft} maxLength={MAX_RULE_LENGTH} onChange={(event) => setDraft(event.target.value)} placeholder="예: 견적서에는 부가세를 따로 적어" aria-label="새 규칙" />
      <button type="submit" className={styles.addButton} disabled={busy || !draft.trim()}>{memory.busyId === "new" ? "저장하는 중…" : "규칙 추가"}</button>
    </form>
    {addError ? <p className={styles.error} role="alert">{addError}</p> : null}
    {memory.loadError ? <p className={styles.error} role="alert">{memory.loadError} <button type="button" className={styles.weak} onClick={() => void memory.reload()}>다시 불러오기</button></p> : null}
    {!rules ? (memory.loadError ? null : <p className={styles.empty} role="status">규칙을 불러오는 중이에요</p>)
      : !rules.length && !removed.length ? <p className={styles.empty}>아직 기억하는 규칙이 없어요</p>
        : <div className={styles.rows}>
          {rules.map((rule) => <Fragment key={rule.id}>
            {strips(rule.id)}
            <div className={styles.row} data-off={!rule.active}>
              {editing?.id === rule.id ? <form className={styles.edit} onSubmit={(event) => { event.preventDefault(); void save(); }}>
                <textarea autoFocus rows={2} maxLength={MAX_RULE_LENGTH} value={editing.text} aria-label="규칙 내용" onChange={(event) => setEditing({ id: rule.id, text: event.target.value })} />
                <span className={styles.actions}>
                  <button type="submit" className={styles.outline} disabled={busy || !editing.text.trim()}>{memory.busyId === rule.id ? "저장하는 중…" : "저장"}</button>
                  <button type="button" className={styles.weak} onClick={() => { setEditing(null); setRowError(null); }}>취소</button>
                </span>
              </form> : <>
                <div className={styles.text}>
                  <strong>{rule.text}</strong>
                  <small title={new Date(rule.createdAt).toLocaleString("ko-KR")}>{originText(rule)}</small>
                </div>
                <span className={styles.actions}>
                  <button type="button" role="switch" className={styles.switch} aria-checked={rule.active} aria-label={`${rule.text} ${rule.active ? "켜짐" : "꺼짐"}`} disabled={busy}
                    onClick={() => void onRow(rule.id, () => memory.setActive(rule.id, !rule.active))}><i /><span>{rule.active ? "켜짐" : "꺼짐"}</span></button>
                  <button type="button" className={styles.weak} disabled={busy} onClick={() => { setRowError(null); setEditing({ id: rule.id, text: rule.text }); }}>수정</button>
                  <button type="button" className={styles.weak} disabled={busy} onClick={() => void remove(rule)}>삭제</button>
                </span>
              </>}
              {rowError?.id === rule.id ? <p className={styles.error} role="alert">{rowError.text}</p> : null}
            </div>
          </Fragment>)}
          {[...new Set(strayStrips)].flatMap(strips)}
          {strips(null)}
        </div>}
  </section>;
}
