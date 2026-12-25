"use client";

import Link from "next/link";
import { BookOpen, ChevronLeft, ChevronRight, HardDrive } from "lucide-react";
import { AgentMemory } from "@/components/settings/AgentMemory";
import ui from "./MobileUi.module.css";

export default function MobileSettings({ onOpenMemory, onBack }: { onOpenMemory: () => void; onBack: () => void }) {
  return <section className={ui.page} aria-label="설정">
    <header className={ui.top}><button type="button" className={ui.back} onClick={onBack} aria-label="뒤로"><ChevronLeft size={24} /></button><h1>설정</h1></header>
    <div className={ui.rows}>
      <button type="button" className={ui.row} onClick={onOpenMemory}><BookOpen size={20} /><span className={ui.rowText}>올리비아 기억<small>채팅에서 지키는 업무 규칙</small></span><ChevronRight size={18} /></button>
      <Link className={ui.row} href="/admin/team-chat-settings"><HardDrive size={20} /><span className={ui.rowText}>파일 저장소 연결</span><ChevronRight size={18} /></Link>
    </div>
  </section>;
}

export function MobileMemory({ onBack }: { onBack: () => void }) {
  return <section className={ui.page} aria-label="올리비아 기억">
    <header className={ui.top}><button type="button" className={ui.back} onClick={onBack} aria-label="뒤로"><ChevronLeft size={24} /></button><h1>올리비아 기억</h1></header>
    <p className={ui.hint}>올리비아가 채팅에서 지키는 업무 규칙이에요. 끄거나 지우면 다음 말부터 쓰지 않아요.</p>
    <AgentMemory surface="mobile" />
  </section>;
}
