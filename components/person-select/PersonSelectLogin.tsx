"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AppIcon } from "@/components/AppIcon";
import { CalendarClock, ImageIcon, KeyRound } from "lucide-react";
import { formatSeoulDeadline } from "@/lib/person-select/date";
import {
  isSchoolPersonSelectEvent as isSchoolEvent,
  PERSON_SELECT_FIRST_PHOTO_TIMER_KEY,
  type PersonSelectPublicEvent as PublicEvent,
} from "./personSelectPublicModel";
import { clearPersonSelectImageCache } from "./usePersonSelectImages";
import { personSelectJsonFetch as jsonFetch } from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";

export function PersonSelectLogin({ slug, event }: { slug: string; event: PublicEvent | null }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const school = !!event && isSchoolEvent(event);
  const deadline = event?.deadline_at && formatSeoulDeadline(event.deadline_at);

  async function submit(formEvent: React.FormEvent) {
    formEvent.preventDefault();
    setBusy(true); setError("");
    try {
      clearPersonSelectImageCache(slug);
      window.sessionStorage.setItem(PERSON_SELECT_FIRST_PHOTO_TIMER_KEY, String(Date.now()));
      await jsonFetch(`/api/pick/${slug}/login`, { method: "POST", body: JSON.stringify({ name, pin }) });
      router.replace(`/pick/${slug}/home`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "이름 또는 비밀번호가 맞지 않아요.");
    } finally {
      setBusy(false);
    }
  }

  return <main className={styles.loginPage}>
    <section className={styles.loginShell}>
      <header className={styles.mobileLoginTitle}>
        <AppIcon name="select-gallery" size={46} aria-hidden="true" />
        <div><span>포토클리닉</span><h1>{event?.title || "사진 프로젝트"}</h1></div>
      </header>
      <div className={styles.loginIntro}>
        <div>
          <div className={styles.mark}><ImageIcon size={22} /></div>
          <p className={styles.eyebrow}>{event?.title || "개인별 사진 셀렉"}</p>
          <h1>{school ? "선생님의 사진을 직접 골라주세요." : "내 사진을 직접 골라주세요."}</h1>
          <p>{school ? "졸업앨범에" : "앞으로"} 사용할 사진을 확인하고<br />원하는 보정 내용을 남길 수 있어요.</p>
        </div>
        <div className={styles.stepList}>
          <span><b>1</b> 이름과 PIN으로 들어가기</span>
          <span><b>2</b> 정해진 장수만큼 사진 고르기</span>
          <span><b>3</b> 보정 요청을 남기고 제출하기</span>
        </div>
      </div>
      <form className={styles.loginForm} onSubmit={submit}>
        <p className={styles.eyebrow}>개인별 사진 셀렉</p>
        <h2>내 사진 보기</h2>
        <p className={styles.muted}>{school ? "학교에서" : "포토클리닉에서"} 받은 이름과 PIN을 입력하세요.</p>
        {deadline ? <p className={styles.loginDeadline}><CalendarClock size={15} aria-hidden="true" />선택 마감 {deadline}</p> : null}
        {event?.status === "draft" ? <div className={styles.error}>아직 열리지 않았어요.</div> : null}
        <div className={styles.field}><label htmlFor="pick-name">이름</label><input id="pick-name" className={styles.input} value={name} onChange={(inputEvent) => setName(inputEvent.target.value)} autoComplete="name" placeholder={school ? "선생님 이름" : "이름"} /></div>
        <div className={styles.field}><label htmlFor="pick-pin">PIN 번호</label><input id="pick-pin" type="password" maxLength={4} className={`${styles.input} ${styles.pin}`} value={pin} onChange={(inputEvent) => setPin(inputEvent.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" autoComplete="one-time-code" placeholder="숫자 4자리" /></div>
        {error ? <div className={styles.error} role="alert">{error}</div> : null}
        <button className={`${styles.primary} ${styles.loginButton}`} disabled={busy || event?.status === "draft" || !name.trim() || pin.length !== 4}>{busy ? "확인하는 중이에요" : "들어가기"}</button>
        <p className={styles.deadline}><KeyRound size={15} aria-hidden="true" />{school ? "PIN을 잊으셨다면 학교 담당 선생님께 문의해 주세요." : "PIN을 잊으셨다면 포토클리닉에 문의해 주세요."}</p>
      </form>
    </section>
  </main>;
}
