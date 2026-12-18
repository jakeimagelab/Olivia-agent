"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronRight, ImageIcon, ShoppingBag } from "lucide-react";
import PersonSelectDeliveryReview from "./PersonSelectDeliveryReview";
import { PersonSelectCustomerStageHeader } from "./PersonSelectCustomerStageHeader";
import { PersonSelectGroupPhotos } from "./PersonSelectGroupPhotos";
import { personSelectFeedbackPath, personSelectProgress } from "./personSelectProgress";
import { PersonSelectOfferNotice as OfferNotice } from "./PersonSelectOfferNotice";
import { PersonSelectPcWorkspace as PcWorkspace } from "./PersonSelectPcWorkspace";
import type { PersonSelectChoice } from "./usePersonChoiceSync";
import {
  formatPersonSelectWon as won,
  isPersonSelectCategoryComplete as isComplete,
  isSchoolPersonSelectEvent as isSchoolEvent,
  personSelectExtraCount as extraCount,
  personSelectNeedMessage as needMessage,
  shortPersonSelectFileName as shortFileName,
} from "./personSelectPublicModel";
import { usePendingPersonChoiceSyncCount, usePersonSelectData as useSelectionData } from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";
import { resolvePersonSelectCustomerStage, type PersonSelectCustomerStageNumber } from "@/lib/person-select/adminWorkspace";
import { formatPersonNameWithHonorific } from "@/lib/person-select/folderRules";

export function PersonSelectHome({ slug }: { slug: string }) {
  const router = useRouter();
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
  if (loading) return <main className={styles.page}><div className={styles.done}>사진을 불러오는 중이에요</div></main>;
  if (!me) return <main className={styles.page}><div className={styles.done}>{error || "다시 로그인해 주세요."}</div></main>;
  const stageHeader = <PersonSelectCustomerStageHeader title={me.event.title} viewerName={me.person.display_name} currentStage={currentStage} viewingStage={viewingStage} onStageChange={setViewingStage} offersOpen={me.event.offers_open === true} offersHref={`/pick/${slug}/order`} waitingForDelivery={waitingForDelivery}
    trailing={me.groupPhotos?.length ? <PersonSelectGroupPhotos photos={me.groupPhotos} /> : undefined} />;
  const originalsByImageId = Object.fromEntries(me.categories.flatMap((category) => category.choices.flatMap((choice) => choice.thumb_url ? [[choice.image_id, choice.thumb_url] as const] : [])));
  if (viewingStage === 2 || viewingStage === 3) return <PersonSelectDeliveryReview apiBase={`/api/pick/${slug}`} title={me.event.title} viewerName={me.person.display_name} topContent={stageHeader} mode={viewingStage === 3 ? "download" : "review"} originalsByImageId={originalsByImageId} />;
  const { visible: visibleCategories, required, missing, ready } = personSelectProgress(me);
  const completed = required.filter(isComplete).length;
  const resolvedPcActiveKey = visibleCategories.some((category) => category.key === pcActiveKey) ? pcActiveKey : visibleCategories[0]?.key ?? "profile";

  if (me.person.submitted_at) return <main className={styles.page}>{stageHeader}<PastSelectionSummary me={me} /></main>;

  return <main className={`${styles.page} ${styles.pcHomePage} ${styles.pcHomePageWithStage}`}>
    {stageHeader}
    <div className={styles.pcStageControls}>
      <div className={styles.pillbar}>{visibleCategories.map((category) => <button key={category.key} className={`${styles.pill} ${resolvedPcActiveKey === category.key ? styles.pillActive : ""}`} disabled={pendingSyncCount > 0 && resolvedPcActiveKey !== category.key} onClick={() => setPcActiveKey(category.key)}>{isComplete(category) ? <Check size={14} aria-hidden="true" /> : null}{category.label}{category.key === "homeroom" && me.person.group_label ? ` · ${me.person.group_label}` : ""}{category.need > 1 ? ` ${category.choices.length}/${category.need}` : ""}</button>)}</div>
      <strong className={styles.pcHeaderProgress}>{completed} / {required.length} 항목 완료</strong>
    </div>
    <section className={`${styles.content} ${styles.mobileOnly}`}>
      <div className={styles.hello}><div><p className={styles.eyebrow}>사진 셀렉</p><h1>{formatPersonNameWithHonorific(me.person.display_name, isSchoolEvent(me.event) ? "선생님" : "님")}</h1><p className={styles.muted}>각 항목에서 정해진 장수만큼 사진을 골라주세요.</p></div><div className={styles.progressText}>{completed} / {required.length} 항목 완료</div></div>
      {me.event.locked ? <div className={styles.notice}>선택이 마감됐어요. 변경이 필요하면 포토클리닉에 연락해 주세요.</div> : null}
      <OfferNotice me={me} />
      <div className={styles.categoryList}>{visibleCategories.map((category) => {
        const first = category.choices[0];
        return <button key={category.key} className={styles.categoryRow} onClick={() => router.push(`/pick/${slug}/c/${category.key}`)}>
          {first?.thumb_url ? <img className={styles.choiceThumb} src={first.thumb_url} alt="고른 사진" draggable={false} onContextMenu={(event) => event.preventDefault()} /> : <span className={`${styles.choiceThumb} ${styles.emptyThumb}`}><ImageIcon size={21} /></span>}
          <div><h3>{category.label}{category.key === "homeroom" && me.person.group_label ? ` · ${me.person.group_label}` : ""}</h3><p>{category.choices.length === 0 ? `${category.image_count}장 중 ${category.need}장 선택` : category.need === 1 && category.choices.length === 1 ? shortFileName(first.original_file_name) : extraCount(category) ? `${category.choices.length}장 골랐어요 (기본 ${category.need} + 추가 ${extraCount(category)})` : `${category.choices.length} / ${category.need}장 골랐어요`}</p></div>
          <span className={`${styles.badge} ${isComplete(category) ? "" : styles.badgePending}`}>{category.choices.length ? `${category.choices.length}장 선택` : "미선택"}</span>
          <ChevronRight size={18} />
        </button>;
      })}
        {me.event.offers_open === true && ((me.event.offers ?? []).length || me.event.extra_price) ? <button className={styles.categoryRow} onClick={() => router.push(`/pick/${slug}/order`)}>
          <span className={`${styles.choiceThumb} ${styles.emptyThumb}`}><ShoppingBag size={21} /></span>
          <div><h3>추가 주문</h3><p>{me.order?.lines.length ? me.order.lines.map((line) => line.label).join(" · ") : "추가 보정 · 액자 · 앨범 신청"}</p></div>
          <span className={`${styles.badge} ${me.order?.total ? styles.badgePending : ""}`}>{me.order?.total ? won(me.order.total) : "선택 사항"}</span>
          <ChevronRight size={18} />
        </button> : null}
      </div>
      <div className={styles.stepsCard}><h3>사진 셀렉은 이렇게 진행돼요</h3><div className={styles.stepList}><span><b>1</b>사진 고르기</span><span><b>2</b>보정 요청</span><span><b>3</b>확인 및 제출</span></div></div>
    </section>
    <PcWorkspace key={resolvedPcActiveKey} slug={slug} me={me} activeKey={resolvedPcActiveKey}
      pendingSyncCount={pendingSyncCount} onNextCategory={setPcActiveKey} onChoicesChange={rememberChoices} />
    <footer className={`${styles.submitDock} ${styles.mobileOnly}`}><div className={styles.submitDockInner}>
      {missing || pendingSyncCount ? <span className={styles.submitReason}>{pendingSyncCount
        ? `저장 안 된 변경 ${pendingSyncCount}건 · 해당 항목에서 다시 저장해 주세요.`
        : missing && needMessage(missing)}</span> : null}
      <button className={styles.primary} disabled={!ready || me.event.locked || pendingSyncCount > 0}
        onClick={() => router.push(personSelectFeedbackPath(slug, resolvedPcActiveKey))}>선택 완료</button>
    </div></footer>
  </main>;
}

function PastSelectionSummary({ me }: { me: NonNullable<ReturnType<typeof useSelectionData>["me"]> }) {
  const choices = useMemo(() => me.categories.flatMap((category) => category.choices.map((choice) => ({ ...choice, categoryLabel: category.label }))), [me.categories]);
  return <section className={styles.pastSelection}><div><p className={styles.eyebrow}>제출한 선택</p><h2>고른 사진 {choices.length}장</h2><span>지난 단계는 확인만 할 수 있어요. 변경이 필요하면 포토클리닉에 요청해 주세요.</span></div><div className={styles.pastSelectionGrid}>{choices.map((choice, index) => <article key={choice.image_id}><div>{choice.thumb_url ? <img src={choice.thumb_url} alt={choice.original_file_name} /> : <ImageIcon />}</div><i>{index + 1}</i><strong>{choice.categoryLabel}</strong><span>{choice.original_file_name}</span></article>)}</div></section>;
}
