"use client";

import { useMemo, useState } from "react";
import Button from "@/components/ui/Button";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { buildClassicChoiceFeedbackPatches } from "@/lib/person-select/classicChoicePatches";
import { shortPersonSelectFileName, type PersonSelectMeData } from "./personSelectPublicModel";
import { personSelectProgress } from "./personSelectProgress";
import { usePersonChoiceSync } from "./usePersonChoiceSync";
import { usePersonSelectFinalSubmission } from "./usePersonSelectFinalSubmission";
import { usePendingPersonChoiceSyncCount, usePersonSelectData } from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";
import mobile from "./PersonSelectCompletion.module.css";

type FeedbackProps = { slug: string; categoryKey: string };

export function PersonSelectFeedback({ slug, categoryKey }: FeedbackProps) {
  const router = useRouter();
  const { me, loading, error } = usePersonSelectData(slug);
  const pending = usePendingPersonChoiceSyncCount(slug);
  if (loading) return <main className={`${styles.page} ${mobile.page}`}><div className={`${styles.done} ${mobile.state}`}>사진을 불러오는 중이에요</div></main>;
  const progress = me && personSelectProgress(me);
  if (!me || !progress?.ready || me.event.locked || me.person.submitted_at || pending) {
    const reason = error || (me?.person.submitted_at ? "이미 제출한 선택입니다." : me?.event.locked ? "선택이 마감됐어요."
      : pending ? "저장되지 않은 사진 선택이 있어요." : "필요한 사진을 모두 골라주세요.");
    return <main className={`${styles.page} ${mobile.page}`}><div className={`${styles.done} ${mobile.state}`}>
      <p>{reason}</p><button className={`${styles.secondary} ${mobile.secondary}`} onClick={() => router.replace(`/pick/${slug}/home`)}>사진 선택으로</button>
    </div></main>;
  }
  return <FeedbackForm me={me} slug={slug} categoryKey={categoryKey} />;
}

function FeedbackForm({ me, slug, categoryKey }: FeedbackProps & { me: PersonSelectMeData }) {
  const router = useRouter();
  const [returning, setReturning] = useState(false);
  const rows = useMemo(() => personSelectProgress(me).visible.flatMap((item) =>
    item.choices.map((choice) => ({ choice, label: item.label }))), [me]);
  const choices = useMemo(() => rows.map(({ choice }) => choice), [rows]);
  const images = useMemo(() => choices.map((choice) => ({
    id: choice.image_id, original_file_name: choice.original_file_name,
    thumb_url: choice.thumb_url ?? "", preview_url: "", width: null, height: null,
  })), [choices]);
  // The existing batch API saves by image id across all categories in this person's session.
  const sync = usePersonChoiceSync({ slug, categoryKey: null, initialChoices: choices, images, enabled: true });
  const drafts = new Map(sync.displayedChoices.map((choice) => [choice.image_id, choice]));
  const changed = rows.some(({ choice }) => !drafts.has(choice.image_id));
  const { submitting, submitError, confirmSubmit } = usePersonSelectFinalSubmission({
    slug,
    flushPending: sync.flushNow,
    onSubmitted: () => router.replace(`/pick/${slug}/home`),
  });
  const busy = submitting || returning;
  async function editSelection() {
    setReturning(true);
    if (!(await sync.flushNow())) {
      setReturning(false);
      return;
    }
    router.replace(window.matchMedia("(min-width: 1024px)").matches
      ? `/pick/${slug}/home` : `/pick/${slug}/c/${encodeURIComponent(categoryKey)}`);
  }

  return <main className={`${styles.page} ${styles.feedbackPage} ${mobile.page}`}>
    <header className={`${styles.topbar} ${mobile.topbar}`}>
      <button type="button" className={`${styles.weak} ${mobile.weak}`} disabled={busy} onClick={() => void editSelection()}><ArrowLeft size={18} /> 사진 다시 고르기</button>
      <strong>보정 요청</strong>
    </header>
    <section className={`${styles.feedbackContent} ${mobile.content}`}>
      <h1>고른 사진 {rows.length}장</h1>
      <p className={styles.muted}>사진별로 원하는 보정을 남겨주세요. 비워 두면 자연스럽게 보정합니다.</p>
      {rows.map(({ choice, label }, index) => {
        const draft = drafts.get(choice.image_id) ?? choice;
        const update = (keys: string[], memo: string) => sync.enqueue(buildClassicChoiceFeedbackPatches(choice.image_id, keys, memo));
        return <fieldset className={`${styles.feedbackPhoto} ${mobile.photo}`} key={choice.image_id} disabled={busy || changed} aria-label={`${index + 1}번 사진 ${choice.original_file_name}`}>
          <div className={`${styles.selectedCard} ${mobile.selected}`}>
            {choice.thumb_url && <img src={choice.thumb_url} alt={choice.original_file_name} draggable={false} onContextMenu={(event) => event.preventDefault()} />}
            <div><p className={styles.eyebrow}>{label} · {index + 1} / {rows.length}</p>
              <strong title={choice.original_file_name}>{shortPersonSelectFileName(choice.original_file_name)}</strong></div>
          </div>
          {me.event.retouch_options.length > 0 && <div className={`${styles.chipGrid} ${mobile.options}`} role="group" aria-label="보정 체크리스트">
            {me.event.retouch_options.map((option) => {
              const active = draft.retouch_keys.includes(option.key);
              return <button type="button" key={option.key} aria-pressed={active}
                className={`${styles.chip} ${active ? styles.chipActive : ""}`}
                onClick={() => update(active ? draft.retouch_keys.filter((key) => key !== option.key) : [...draft.retouch_keys, option.key], draft.memo)}>
                {active && <Check size={14} aria-hidden="true" />}{option.label}
              </button>;
            })}
          </div>}
          <div className={`${styles.field} ${mobile.field}`}>
            <label htmlFor={`pick-memo-${choice.id}`}>메모</label>
            <textarea id={`pick-memo-${choice.id}`} className={styles.textarea} maxLength={me.event.memo_max}
              value={draft.memo} onChange={(event) => update(draft.retouch_keys, event.target.value)}
              placeholder="추가로 원하는 내용을 적어주세요." />
            <span className={styles.counter}>{draft.memo.length} / {me.event.memo_max}</span>
          </div>
        </fieldset>;
      })}
    </section>
    <footer className={`${styles.feedbackDock} ${mobile.dock}`}><div>
      {changed || submitError ? <p role="alert" className={styles.submitReason}>{changed ? "선택이 변경됐어요. 사진을 다시 확인해 주세요." : submitError}</p> : null}
      <small role="status">{sync.status === "error" || sync.status === "retrying"
        ? "저장하지 못한 변경이 있어요. 확인을 누르면 저장을 다시 시도합니다."
        : `확인을 누르면 사진 ${rows.length}장과 보정 요청이 최종 제출됩니다.`}</small>
      <Button variant="primary" className={styles.primary} style={{ justifyContent: "center", fontSize: "inherit", borderRadius: 12, boxShadow: "none" }} disabled={busy || changed} onClick={() => void confirmSubmit()}>
        {submitting ? "제출 중…" : "확인"}
      </Button>
    </div></footer>
  </main>;
}
