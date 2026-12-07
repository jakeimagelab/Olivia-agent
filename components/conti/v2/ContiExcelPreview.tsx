"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { CONTI_EXCEL_COLUMNS, sharedMinutesLabel, type ContiExcelImport } from "@/lib/conti/excelColumns";
import { mediaLabel } from "@/lib/conti/exportModel";
import styles from "@/components/conti/v2/ContiV2.module.css";

export default function ContiExcelPreview({ filename, excel, hospitalSelect, saving, error, onClose, onCreate }: {
  filename: string;
  excel: ContiExcelImport;
  hospitalSelect: ReactNode;
  saving: boolean;
  error: string;
  onClose: () => void;
  onCreate: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog
    ref={dialog}
    className={styles.excelPreview}
    aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
  >
    <header className={styles.excelPreviewHeader}>
      <div><h2 id={titleId}>엑셀 미리보기</h2><p>{filename} · 장면 {excel.conti.length}개 · 체크리스트 {excel.checklist.length}개</p></div>
      <button type="button" className={styles.iconButton} disabled={saving} onClick={onClose} aria-label="엑셀 미리보기 닫기"><X size={18} /></button>
    </header>
    <div className={styles.excelPreviewHospital}><label>병원 연결 <small>선택</small></label>{hospitalSelect}</div>
    <div className={styles.excelPreviewViewport} tabIndex={0} role="region" aria-label="가져올 장면 표">
      <table className={styles.excelPreviewTable}>
        <thead><tr>{CONTI_EXCEL_COLUMNS.map((column) => <th key={column.key} scope="col">{column.label}</th>)}{excel.extraColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{excel.conti.map((scene, index) => <tr key={index}>
          {CONTI_EXCEL_COLUMNS.map(({ key }) => {
            const value = key === "media" ? (scene.media === "none" ? "" : mediaLabel(scene.media))
              : key === "minutes" && scene.minutesWith ? sharedMinutesLabel(scene.minutesWith) : scene[key];
            return <td key={key}>{value}</td>;
          })}
          {excel.extraColumns.map((label) => <td key={label}>{scene.extra[label]}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {error ? <p className={styles.hospitalShareError} role="alert">{error}</p> : null}
    <footer className={styles.excelPreviewFooter}>
      <button type="button" className={styles.secondaryAction} disabled={saving} onClick={onClose}>취소</button>
      <button type="button" className={styles.primarySaveAction} disabled={saving} onClick={onCreate}>{saving ? "콘티 생성 중…" : "이대로 만들기"}</button>
    </footer>
  </dialog>;
}
