"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { reasonOf } from "@/lib/olivia/mobile/request";
import ui from "./MobileUi.module.css";

const VISIBLE_MS = 7_000;
type Notice = { id: number; text: string; undo?: () => Promise<unknown> | unknown };

/** 방금 한 일 한 줄과 [되돌리기]. 화면마다 따로 두지 않고 마지막 한 건만 보여준다. */
export const useUndoStore = create<{ notice: Notice | null }>(() => ({ notice: null }));
let sequence = 0;

export function showUndo(text: string, undo?: Notice["undo"]) {
  const id = ++sequence;
  useUndoStore.setState({ notice: { id, text, undo } });
  return id;
}

/** 같은 안내가 아직 떠 있을 때만 문구를 바꾼다. */
export function updateUndo(id: number, text: string) {
  if (useUndoStore.getState().notice?.id === id) useUndoStore.setState({ notice: { id: ++sequence, text } });
}

export function MobileUndoStrip({ dock = false }: { dock?: boolean }) {
  const notice = useUndoStore((state) => state.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      if (useUndoStore.getState().notice?.id === notice.id) useUndoStore.setState({ notice: null });
    }, VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const undo = async () => {
    useUndoStore.setState({ notice: null });
    try { await notice.undo?.(); }
    catch (error) { showUndo(reasonOf(error, "되돌리지 못했어요.")); }
  };
  return <div className={dock ? `${ui.undo} ${ui.undoDock}` : ui.undo} role="status">
    <span>{notice.text}</span>
    {notice.undo ? <button type="button" onClick={() => void undo()}>되돌리기</button> : null}
  </div>;
}
