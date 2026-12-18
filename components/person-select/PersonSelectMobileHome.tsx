"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { CalendarClock, Check, ChevronRight, Folder, Images, ShoppingBag } from "lucide-react";
import { formatSeoulDeadline } from "@/lib/person-select/date";
import { PersonSelectOfferNotice } from "./PersonSelectOfferNotice";
import { personSelectFeedbackPath, type personSelectProgress } from "./personSelectProgress";
import { formatPersonSelectWon, isPersonSelectCategoryComplete, type PersonSelectMeData } from "./personSelectPublicModel";
import { usePersonSelectImages } from "./usePersonSelectImages";
import styles from "./PersonSelectMobileHome.module.css";

type MobileHomeProps = {
  me: PersonSelectMeData;
  slug: string;
  progress: ReturnType<typeof personSelectProgress>;
  pendingSyncCount: number;
};

export function PersonSelectMobileHome({ me, slug, progress, pendingSyncCount }: MobileHomeProps) {
  const router = useRouter();
  const { visible, required, missing, selected, ready } = progress;
  const target = missing ?? visible[0];
  const total = visible.reduce((sum, item) => sum + item.image_count, 0);
  const goal = required.reduce((sum, item) => sum + item.need, 0);
  // Extra picks in one category must never fill another category's quota.
  const filled = required.reduce((sum, item) => sum + Math.min(item.need, item.choices.length), 0);
  const deadline = me.event.deadline_at && formatSeoulDeadline(me.event.deadline_at);
  const categoryUrl = (key: string) => `/pick/${slug}/c/${encodeURIComponent(key)}`;
  const locked = me.event.locked;
  const status = locked ? "선택이 마감됐어요. 변경은 포토클리닉에 문의해 주세요."
    : pendingSyncCount ? `저장하지 못한 변경이 ${pendingSyncCount}건 있어요. 해당 항목에서 다시 저장해 주세요.`
    : !target ? "아직 공개된 사진이 없어요."
    : ready ? "고른 사진에 보정 요청을 남기고 제출해 주세요."
    : missing && missing.choices.length > missing.max ? `${missing.label} 항목은 최대 ${missing.max}장까지 고를 수 있어요.`
    : selected && filled < goal ? `${goal - filled}장 더 고르면 보정 요청으로 넘어가요.`
    : goal ? `총 ${goal}장을 고르면 보정 요청으로 넘어가요.` : "원하는 사진을 골라 주세요.";

  return <section className={styles.home} aria-label="사진 선택 현황">
    <div className={styles.summary}>
      <div className={styles.counts}>
        <h2>고른 사진 <strong>{selected}장</strong></h2>
        {goal > 0 && <span>{filled} / {goal}장{selected > filled && ` · 추가 ${selected - filled}장`}</span>}
      </div>
      {goal > 0 && <progress value={filled} max={goal} aria-label="필수 사진 선택" />}
      <p role="status">{status}</p>
      {!locked && target && <button type="button" className={styles.action} disabled={ready && pendingSyncCount > 0}
        onClick={() => router.push(ready ? personSelectFeedbackPath(slug, target.key) : categoryUrl(target.key))}>
        {ready ? "선택 완료" : selected ? "사진 고르기 계속" : "사진 고르기 시작"}<ChevronRight size={18} aria-hidden="true" />
      </button>}
    </div>

    {target && <>
      <div className={styles.sectionHead}><h2>원본 사진</h2><span>전체 {total.toLocaleString("ko-KR")}장</span></div>
      {visible.length === 1
        ? <HomeFolders slug={slug} category={target.key} url={categoryUrl(target.key)} label={target.label} />
        : <div className={styles.list}>{visible.map((item) => {
          const complete = isPersonSelectCategoryComplete(item);
          const thumb = item.choices[0]?.thumb_url;
          return <button type="button" key={item.key} onClick={() => router.push(categoryUrl(item.key))}>
            {thumb ? <Image src={thumb} alt="" width={38} height={38} unoptimized draggable={false} /> : <Folder size={22} />}
            <span><strong>{item.label}{item.key === "homeroom" && me.person.group_label ? ` · ${me.person.group_label}` : ""}</strong>
              <small>{item.image_count}장 중 {item.need ? `${item.need}장 선택` : "자유 선택"}</small>
            </span>
            <span>{complete && item.choices.length > 0 && <Check size={15} />}{item.choices.length}장 선택</span>
            <ChevronRight size={17} />
          </button>;
        })}</div>}
    </>}
    {deadline && <p className={styles.deadline}><CalendarClock size={15} />선택 마감 {deadline}</p>}
    <PersonSelectOfferNotice me={me} />
    {me.event.offers_open && (me.event.offers?.length || me.event.extra_price) ? <div className={styles.list}>
      <button type="button" onClick={() => router.push(`/pick/${slug}/order`)}>
        <ShoppingBag size={21} />
        <span><strong>추가 주문</strong><small>{me.order?.lines.length ? me.order.lines.map((line) => line.label).join(" · ") : "추가 보정 · 액자 · 앨범"}</small></span>
        <span>{me.order?.total ? formatPersonSelectWon(me.order.total) : "선택 사항"}</span>
        <ChevronRight size={17} />
      </button>
    </div> : null}
  </section>;
}

function HomeFolders({ slug, category, url, label }: { slug: string; category: string; url: string; label: string }) {
  const router = useRouter();
  // Reuse the picker's first page. No preloading of individual subfolders.
  const { folders, loading, images } = usePersonSelectImages(slug, category, undefined, "both");
  const children = folders?.manifest.folders.flatMap((folder, index) => folder.parentPath === folders.current
    ? [{ ...folder, index }] : []) ?? [];
  return <div className={styles.list} aria-busy={loading}>
    {children.map((folder) => <button key={folder.path} type="button" onClick={() => router.push(`${url}?folder=${folder.index}`)}>
      <Folder size={22} /><strong>{folder.name}</strong><span>{folder.totalCount.toLocaleString("ko-KR")}장</span><ChevronRight size={17} />
    </button>)}
    {(!children.length || images.length > 0) && <button type="button" onClick={() => router.push(url)}>
      <Images size={22} /><strong>{children.length ? "현재 폴더의 사진" : label}</strong>
      <span>{loading ? "불러오는 중" : "사진 보기"}</span><ChevronRight size={17} />
    </button>}
  </div>;
}
