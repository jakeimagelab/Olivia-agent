"use client";

import { useState } from "react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { KIOSK_BRAND_COLOR, kioskMediaUrl, type KioskProject } from "@/lib/photo-share/kiosk/types";
import adminStyles from "./KioskAdmin.module.css";

const slugPattern = "[a-z0-9]+(?:-[a-z0-9]+)*";

export default function KioskProjectFields({ project }: { project?: KioskProject }) {
  const [gridEnabled, setGridEnabled] = useState(project?.grid_mode_enabled ?? false);
  const [mailEnabled, setMailEnabled] = useState(project?.mail_request_enabled ?? true);
  const showFeatureSwitches = Boolean(project) || gridEnabled;
  const background = project?.grid_background_asset_id;

  return (
    <div className={styles.formGrid}>
      <label className={styles.field}>
        프로젝트명
        <input name="title" className={styles.input} defaultValue={project?.title} placeholder="IHCF 현장 키오스크" required maxLength={120} />
      </label>
      {!project && (
        <label className={styles.field}>
          공개 주소 (/k/)
          <input name="slug" className={styles.input} placeholder="ihcf-2026" pattern={slugPattern}
            title="영문 소문자, 숫자, 하이픈" autoCapitalize="none" spellCheck={false} required maxLength={80} />
        </label>
      )}
      <label className={styles.field}>
        행사명
        <input name="event_name" className={styles.input} defaultValue={project?.event_name}
          placeholder={gridEnabled ? "Metanet Executive Year-End Party 2026" : "IHCF 2026 정기총회 및 송년의 밤"} required maxLength={150} />
      </label>
      <label className={styles.field}>
        행사 일시
        <input name="event_datetime" className={styles.input} defaultValue={project?.event_datetime}
          placeholder="2026년 12월 14일 월요일" maxLength={100} />
      </label>
      <label className={styles.field}>
        장소
        <input name="venue" className={styles.input} defaultValue={project?.venue}
          placeholder="JW메리어트호텔 그랜드볼룸" maxLength={150} />
      </label>
      <label className={styles.field}>
        브랜드 색상
        <input name="brand_color" type="color" className={styles.input} defaultValue={project?.brand_color ?? KIOSK_BRAND_COLOR} />
      </label>
      <label className={styles.field}>
        로고 이미지
        <input name="logo" type="file" className={styles.input} accept="image/jpeg,image/png,image/webp" />
      </label>
      <div className={adminStyles.featureSwitches} role="group" aria-label="키오스크 기능">
        <label className={adminStyles.statusToggle}>
          <input type="hidden" name="grid_mode_enabled" value="false" />
          <input type="checkbox" role="switch" name="grid_mode_enabled" value="true"
            checked={gridEnabled} onChange={(event) => setGridEnabled(event.currentTarget.checked)} />
          그리드 대기화면 사용
        </label>
        <label className={adminStyles.statusToggle} hidden={!showFeatureSwitches}>
          <input type="hidden" name="search_enabled" value="false" disabled={!showFeatureSwitches} />
          <input type="checkbox" role="switch" name="search_enabled" value="true" defaultChecked={project?.search_enabled ?? true}
            disabled={!showFeatureSwitches} />
          이름 검색 사용
        </label>
        <label className={adminStyles.statusToggle} hidden={!showFeatureSwitches}>
          <input type="hidden" name="mail_request_enabled" value={String(mailEnabled)} disabled={!showFeatureSwitches} />
          <input type="checkbox" role="switch" checked={mailEnabled && !gridEnabled} disabled={gridEnabled}
            onChange={(event) => setMailEnabled(event.currentTarget.checked)} />
          메일요청 사용
        </label>
        {gridEnabled && <p className={styles.muted + " " + adminStyles.featureNote}>그리드 모드의 갤러리는 보기 전용입니다.</p>}
      </div>
      <fieldset className={adminStyles.gridFields} hidden={!gridEnabled} disabled={!gridEnabled}>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            가운데 슬로건
            <input name="grid_slogan" className={styles.input} defaultValue={project?.grid_slogan}
              placeholder="Smart Pivot 2027" maxLength={120} />
          </label>
          <label className={styles.field}>
            배경 이미지
            <input name="grid_background" type="file" className={styles.input} accept="image/jpeg,image/png,image/webp" />
            <span className={styles.muted}>세로 1024 × 1366 권장 · 로고와 배경 합계 4MB 이하</span>
            {project && background && (
              /* The saved background is delivered through the kiosk image service. */
              /* eslint-disable-next-line @next/next/no-img-element */
              <img className={adminStyles.backgroundPreview} src={kioskMediaUrl(project.slug, "background", background)}
                alt="현재 배경 이미지" loading="lazy" />
            )}
          </label>
        </div>
      </fieldset>
    </div>
  );
}
