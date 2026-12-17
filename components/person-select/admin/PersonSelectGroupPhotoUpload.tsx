"use client";

import { FolderOpen } from "lucide-react";
import { useRef } from "react";

import type { usePersonSelectGroupPhotoUpload } from "@/components/person-select/admin/hooks/usePersonSelectGroupPhotoUpload";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";

export function PersonSelectGroupPhotoUpload({
  controller,
}: {
  controller: ReturnType<typeof usePersonSelectGroupPhotoUpload>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, progress, selectFolder } = controller;

  return <div className={styles.galleryProjectOptions}>
    <input
      type="file"
      multiple
      accept="image/jpeg,.jpg,.jpeg"
      className={styles.hiddenInput}
      ref={(node) => { input.current = node; node?.setAttribute("webkitdirectory", ""); }}
      onChange={(event) => {
        void selectFolder(event.currentTarget.files);
        event.currentTarget.value = "";
      }}
    />
    <div className={styles.gallerySettingActions}>
      <button type="button" className={styles.secondary} disabled={busy} onClick={() => input.current?.click()}>
        <FolderOpen size={15} aria-hidden="true" />단체사진 폴더 추가
      </button>
      <span className={styles.summary}>하위 폴더의 JPG까지 현재 프로젝트의 고객 링크에 추가돼요.</span>
    </div>
    {progress?.total ? <div className={styles.result} role="status">
      {progress.busy
        ? `단체사진 올리는 중 ${(progress.saved + progress.existing + progress.failed).toLocaleString()} / ${progress.total.toLocaleString()}장`
        : `단체사진 ${progress.saved.toLocaleString()}장 추가`}
      {progress.existing ? ` · 이미 등록 ${progress.existing.toLocaleString()}장` : ""}
      {progress.failed ? ` · 실패 ${progress.failed.toLocaleString()}장` : ""}
    </div> : null}
    {progress?.error ? <div className={styles.warning} role="alert">{progress.error}</div> : null}
  </div>;
}
