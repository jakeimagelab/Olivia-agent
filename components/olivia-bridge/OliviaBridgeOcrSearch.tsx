"use client";

import { Search, X } from "lucide-react";
import type { RefObject } from "react";
import type { useOliviaBridgeOcrSearch } from "./useOliviaBridgeOcrSearch";
import styles from "./OliviaBridgeWorkspace.module.css";

type Ocr = ReturnType<typeof useOliviaBridgeOcrSearch>;

export function OliviaBridgeOcrSearchField({
  ocr, inputRef, disabledReason,
}: {
  ocr: Ocr;
  inputRef: RefObject<HTMLInputElement | null>;
  disabledReason?: string;
}) {
  const running = ocr.result?.status === "running";
  return <form className={styles.ocrSearchField} onSubmit={(event) => {
    event.preventDefault();
    if (!disabledReason && !running) void ocr.search();
  }} onKeyDown={(event) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    ocr.clear();
  }}>
    <label className={styles.filenameSearch}>
      <Search size={13} aria-hidden="true" />
      <input ref={inputRef} type="search" aria-label="사진 속 글자 검색어" placeholder="사진 속 글자 검색" value={ocr.query} onChange={(event) => ocr.setQuery(event.currentTarget.value)} />
      {ocr.query ? <button type="button" aria-label="OCR 검색 지우기" onClick={() => { ocr.clear(); inputRef.current?.focus(); }}><X size={13} aria-hidden="true" /></button> : <kbd>⌘F</kbd>}
    </label>
    <button type="submit" className={styles.ocrSearchButton} disabled={Boolean(disabledReason) || running || !ocr.query.trim()}>찾기</button>
  </form>;
}

export function OliviaBridgeOcrSearchStatus({ ocr, disabledReason, visibleCount }: {
  ocr: Ocr;
  disabledReason?: string;
  visibleCount: number;
}) {
  const { result } = ocr;
  let message = disabledReason ?? "현재 폴더의 JPG에서 한글과 영어를 찾습니다.";
  if (result?.status === "error") message = result.error ?? "OCR 검색에 실패했습니다.";
  else if (result) {
    const total = `${result.processed.toLocaleString("ko-KR")}/${result.total.toLocaleString("ko-KR")}장`;
    const counts = `검색 결과 ${result.matches.size.toLocaleString("ko-KR")}장${result.matches.size !== visibleCount ? ` · 현재 보기 ${visibleCount.toLocaleString("ko-KR")}장` : ""}`;
    const failed = result.failed ? ` · 읽지 못함 ${result.failed.toLocaleString("ko-KR")}장` : "";
    const status = result.status === "running" ? "글자 읽는 중" : result.status === "stopped" ? "중지됨" : "읽기 완료";
    message = `“${result.query}” ${status} ${total} · ${counts}${failed}`;
  }
  return <div className={styles.ocrSearchStatus}>
    <span role="status">{message}</span>
    {result?.status === "running" ? <button type="button" className={styles.ocrSearchButton} onClick={ocr.stop}>중지</button> : null}
  </div>;
}
