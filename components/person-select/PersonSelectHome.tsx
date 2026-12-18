"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Check, ImageIcon } from "lucide-react";
import PersonSelectDeliveryReview from "./PersonSelectDeliveryReview";
import { PersonSelectCustomerStageHeader } from "./PersonSelectCustomerStageHeader";
import { PersonSelectGroupPhotos } from "./PersonSelectGroupPhotos";
import { personSelectProgress } from "./personSelectProgress";
import { PersonSelectMobileHome } from "./PersonSelectMobileHome";
import { PersonSelectPcWorkspace as PcWorkspace } from "./PersonSelectPcWorkspace";
import type { PersonSelectChoice } from "./usePersonChoiceSync";
import { isPersonSelectCategoryComplete as isComplete } from "./personSelectPublicModel";
import { usePendingPersonChoiceSyncCount, usePersonSelectData as useSelectionData } from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";
import { resolvePersonSelectCustomerStage, type PersonSelectCustomerStageNumber } from "@/lib/person-select/adminWorkspace";

const desktopQuery = "(min-width: 1024px)";
function watchLayout(onChange: () => void) {
  const media = window.matchMedia(desktopQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function PersonSelectHome({ slug }: { slug: string }) {
  const desktop = useSyncExternalStore(watchLayout, () => window.matchMedia(desktopQuery).matches, () => false);
  const { me: initial, loading, error } = useSelectionData(slug);
  const [saved, setSaved] = useState<Record<string, PersonSelectChoice[]>>({});
  const rememberChoices = useCallback((key: string, choices: PersonSelectChoice[]) => {
    setSaved((prev) => prev[key] === choices ? prev : { ...prev, [key]: choices });
  }, []);
  const me = useMemo(() => initial && ({
    ...initial,
    categories: initial.categories.map((item) => saved[item.key] ? { ...item, choices: saved[item.key] } : item),
  }), [initial, saved]);
  const pendingSyncCount = usePendingPersonChoiceSyncCount(slug);
  const [pcActiveKey, setPcActiveKey] = useState("profile");
  const [viewingStage, setViewingStage] = useState<PersonSelectCustomerStageNumber>(1);
  const currentStage = resolvePersonSelectCustomerStage({
    submittedAt: me?.person.submitted_at,
    deliveryState: me?.person.delivery_state,
    deliveries: me?.event.delivery_available ? [{ status: me.person.delivery_state === "approved" ? "approved" : "pending" }] : [],
  });
  const waitingForDelivery = Boolean(me?.person.submitted_at) && !me?.event.delivery_available;
  useEffect(() => { setViewingStage(currentStage); }, [currentStage]);
  if (loading) return <main className={`${styles.page} ${styles.homePage}`}><div className={styles.done}>사진을 불러오는 중이에요</div></main>;
  if (!me) return <main className={`${styles.page} ${styles.homePage}`}><div className={styles.done}>{error || "다시 로그인해 주세요."}</div></main>;
  const stageHeader = <PersonSelectCustomerStageHeader title={me.event.title} viewerName={me.person.display_name} currentStage={currentStage} viewingStage={viewingStage} onStageChange={setViewingStage} offersOpen={me.event.offers_open === true} offersHref={`/pick/${slug}/order`} waitingForDelivery={waitingForDelivery}
    trailing={me.groupPhotos?.length ? <PersonSelectGroupPhotos photos={me.groupPhotos} /> : undefined} />;
  const originalsByImageId = Object.fromEntries(me.categories.flatMap((category) => category.choices.flatMap((choice) => choice.thumb_url ? [[choice.image_id, choice.thumb_url] as const] : [])));
  if (viewingStage === 2 || viewingStage === 3) return <PersonSelectDeliveryReview apiBase={`/api/pick/${slug}`} title={me.event.title} viewerName={me.person.display_name} topContent={stageHeader} mode={viewingStage === 3 ? "download" : "review"} originalsByImageId={originalsByImageId} />;
  const progress = personSelectProgress(me);
  const { visible: visibleCategories, required } = progress;
  const completed = required.filter(isComplete).length;
  const resolvedPcActiveKey = visibleCategories.some((category) => category.key === pcActiveKey) ? pcActiveKey : visibleCategories[0]?.key ?? "profile";

  if (me.person.submitted_at) return <main className={`${styles.page} ${styles.homePage}`}>{stageHeader}<PastSelectionSummary me={me} /></main>;

  return <main className={`${styles.page} ${styles.homePage} ${styles.pcHomePage} ${styles.pcHomePageWithStage}`}>
    {stageHeader}
    {desktop ? <>
      <div className={styles.pcStageControls}>
        <div className={styles.pillbar}>{visibleCategories.map((category) => <button key={category.key} className={`${styles.pill} ${resolvedPcActiveKey === category.key ? styles.pillActive : ""}`} disabled={pendingSyncCount > 0 && resolvedPcActiveKey !== category.key} onClick={() => setPcActiveKey(category.key)}>{isComplete(category) ? <Check size={14} aria-hidden="true" /> : null}{category.label}{category.key === "homeroom" && me.person.group_label ? ` · ${me.person.group_label}` : ""}{category.need > 1 ? ` ${category.choices.length}/${category.need}` : ""}</button>)}</div>
        <strong className={styles.pcHeaderProgress}>{completed} / {required.length} 항목 완료</strong>
      </div>
      <PcWorkspace key={resolvedPcActiveKey} slug={slug} me={me} activeKey={resolvedPcActiveKey}
        pendingSyncCount={pendingSyncCount} onNextCategory={setPcActiveKey} onChoicesChange={rememberChoices} />
    </> : <PersonSelectMobileHome me={me} slug={slug} progress={progress} pendingSyncCount={pendingSyncCount} />}
  </main>;
}

function PastSelectionSummary({ me }: { me: NonNullable<ReturnType<typeof useSelectionData>["me"]> }) {
  const choices = useMemo(() => me.categories.flatMap((category) => category.choices.map((choice) => ({ ...choice, categoryLabel: category.label }))), [me.categories]);
  return <section className={styles.pastSelection}><div><p className={styles.eyebrow}>제출한 선택</p><h2>고른 사진 {choices.length}장</h2><span>지난 단계는 확인만 할 수 있어요. 변경이 필요하면 포토클리닉에 요청해 주세요.</span></div><div className={styles.pastSelectionGrid}>{choices.map((choice, index) => <article key={choice.image_id}><div>{choice.thumb_url ? <img src={choice.thumb_url} alt={choice.original_file_name} /> : <ImageIcon />}</div><i>{index + 1}</i><strong>{choice.categoryLabel}</strong><span>{choice.original_file_name}</span></article>)}</div></section>;
}
