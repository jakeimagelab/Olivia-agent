"use client";

import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { PersonSelectHeader as Header } from "./PersonSelectHeader";
import {
  formatPersonSelectWon as won,
  type PersonSelectOrderLine as OrderLine,
} from "./personSelectPublicModel";
import { usePersonSelectData as useSelectionData } from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";
import mobile from "./PersonSelectCompletion.module.css";

export function PersonSelectDone({ slug }: { slug: string }) {
  const router = useRouter();
  const { me, loading } = useSelectionData(slug);
  if (loading || !me) return <main className={`${styles.page} ${mobile.page}`}><div className={`${styles.done} ${mobile.state}`}>사진을 불러오는 중이에요</div></main>;
  return <main className={`${styles.page} ${mobile.page}`}>
    <Header me={me} slug={slug} />
    <section className={`${styles.done} ${mobile.state}`}>
      <div className={`${styles.doneIcon} ${mobile.doneIcon}`}><CheckCircle2 /></div>
      <h1>사진 셀렉을 제출했어요.</h1>
      <p className={styles.muted}>
        <span className={mobile.desktopOnly}>마감 전까지 언제든 선택과 보정 요청을 바꿀 수 있어요.</span>
        <span className={mobile.mobileOnly}>제출한 사진과 보정 요청을 확인해 주세요. 변경이 필요하면 포토클리닉에 알려 주세요.</span>
      </p>
      <div className={`${styles.summaryList} ${mobile.summary}`}>
        {me.categories.flatMap((category) => category.choices.map((choice) => (
          <div className={`${styles.summaryRow} ${mobile.row}`} key={choice.id}>
            <img src={choice.thumb_url || ""} alt="고른 사진" draggable={false} onContextMenu={(event) => event.preventDefault()} />
            <div>
              <strong>{category.label}</strong>
              <p>{choice.original_file_name}</p>
              <small className={styles.muted}>보정 요청 {choice.retouch_keys.length}개 · 메모 {choice.memo ? "있음" : "없음"}</small>
            </div>
          </div>
        )))}
      </div>
      {me.order?.lines.length ? <OrderSummary lines={me.order.lines} total={me.order.total} /> : null}
      <button className={`${styles.secondary} ${mobile.secondary}`} onClick={() => router.push(`/pick/${slug}/home`)}>
        <span className={mobile.desktopOnly}>선택 바꾸기</span>
        <span className={mobile.mobileOnly}>사진 프로젝트로 돌아가기</span>
      </button>
    </section>
  </main>;
}

/** 추가 주문 내역과 합계 */
function OrderSummary({ lines, total }: { lines: OrderLine[]; total: number }) {
  return <div className={`${styles.orderSummary} ${mobile.panel}`}>
    <h3>추가 주문</h3>
    {lines.map((line, index) => <div key={index} className={`${styles.orderSummaryRow} ${mobile.summaryOrder}`}><div><strong>{line.label}</strong>{line.detail ? <small>{line.detail}</small> : null}</div><span>{line.qty} × {won(line.unitPrice)}</span><b>{won(line.amount)}</b></div>)}
    <div className={`${styles.orderSummaryTotal} ${mobile.total}`}><span>합계</span><b>{won(total)}</b></div>
    <p className={styles.muted}>결제 방법은 포토클리닉에서 따로 안내드려요.</p>
  </div>;
}
