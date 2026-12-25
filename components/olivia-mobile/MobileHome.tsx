"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { useHomeAsks } from "@/components/olivia-os/useHomeAsks";
import type { MobileOliviaTarget, MobileResourceType } from "@/lib/olivia/mobile/navigation";
import { nextNasNotice, readNasNotice, setNasNotice, useNasNoticeStore } from "@/lib/olivia/mobile/chatNotices";
import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import MobileConfirmSheet, { type ConfirmTab } from "./MobileConfirmSheet";
import MobileOliviaChat from "./MobileOliviaChat";
import { MobileUndoStrip } from "./MobileUndo";
import { MobileWorkerDots } from "./MobileWorkerDots";
import { todayWorkRows, useMobileWork } from "./MobileWorkProvider";
import { useMobileConfirm } from "./useMobileConfirm";
import ui from "./MobileUi.module.css";

/** NAS가 끊기거나 다시 붙은 순간을 대화 자리에 남긴다. */
function useNasNotice() {
  const { nasTone } = useSharedPhotoWorkerStatus();
  const isHydrated = useOliviaConversationStore((state) => state.isHydrated);
  useEffect(() => {
    if (!isHydrated) return;
    const current = useNasNoticeStore.getState().notice ?? readNasNotice();
    setNasNotice(nextNasNotice(current, nasTone, useOliviaConversationStore.getState().messages.at(-1)?.id ?? null));
  }, [isHydrated, nasTone]);
}

export default function MobileHome({ target, onClearTarget, onOpenPreview, onOpenCalendar, onOpenMail }: {
  target: MobileOliviaTarget | null;
  onClearTarget: () => void;
  onOpenPreview: (resource: { resourceType: MobileResourceType; resourceId: string; temporaryDocumentId?: string }) => void;
  onOpenCalendar: () => void;
  onOpenMail: (id: string) => void;
}) {
  const confirm = useMobileConfirm();
  const { memo, calendar, previousCalendarChecks, date, today } = useMobileWork();
  const startNewConversation = useOliviaConversationStore((state) => state.startNewConversation);
  const [sheet, setSheet] = useState<ConfirmTab | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const closeSheet = useCallback(() => setSheet(null), []);
  useHomeAsks();
  useNasNotice();

  const workCount = memo && date === today ? todayWorkRows(memo, calendar?.tasks, previousCalendarChecks).filter(({ done }) => !done).length : "…";
  const stats: Array<{ tab: ConfirmTab; label: string; value: number | string; attention?: boolean }> = [
    { tab: "schedule", label: "오늘 일정", value: confirm.scheduleState === "loading" ? "…" : confirm.scheduleState === "error" ? "?" : confirm.schedule.length },
    { tab: "confirm", label: "대표님 확인", value: confirm.loading ? "…" : confirm.failedToLoad && !confirm.count ? "?" : confirm.count, attention: !confirm.loading && confirm.count > 0 },
    { tab: "work", label: "오늘 할 일", value: workCount },
  ];

  const newConversation = async () => {
    setStarting(true);
    setError("");
    try { await startNewConversation(); }
    catch (startError) { setError(startError instanceof Error ? startError.message : "새 대화를 만들지 못했어요."); }
    finally { setStarting(false); }
  };

  return <>
    <MobileOliviaChat target={target} onOpenPreview={onOpenPreview} header={<div className={ui.homeTop}>
      <header className={ui.homeBar}>
        <span className={ui.homeMark} aria-hidden="true">O</span>
        <h1>Olivia</h1>
        <MobileWorkerDots />
        <button type="button" className={ui.iconButton} disabled={starting} onClick={() => void newConversation()} aria-label="새 대화"><Plus size={23} /></button>
      </header>
      <div className={ui.stats}>{stats.map(({ tab, label, value, attention }) => (
        <button type="button" key={tab} data-attention={attention || undefined} aria-haspopup="dialog" onClick={() => setSheet(tab)}>{label}<b>{value}</b></button>
      ))}</div>
      {target ? <div className={ui.target}><span>{target.title}에 대해 말하는 중</span><button type="button" className={ui.iconButton} onClick={onClearTarget} aria-label="대상 지우기"><X size={17} /></button></div> : null}
      {error ? <p className={ui.inputNote} role="alert" style={{ marginLeft: 16 }}>{error}</p> : null}
    </div>} />
    {sheet ? <MobileConfirmSheet tab={sheet} confirm={confirm} onClose={closeSheet} onOpenCalendar={onOpenCalendar} onOpenMail={onOpenMail} /> : <MobileUndoStrip dock />}
  </>;
}
