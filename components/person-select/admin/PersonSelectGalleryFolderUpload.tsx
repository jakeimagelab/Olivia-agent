"use client";

import { FolderOpen, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { readApiResponse } from "@/lib/http/apiResponse";
import { GALLERY_STAFF_PHOTO_ZONE, PERSON_SELECT_GALLERY_DISPLAY_KINDS, PERSON_SELECT_GALLERY_DISPLAY_LABELS } from "@/lib/person-select/gallery";
import {
  classifyGalleryPhotoLabel, galleryImportItemSignature, galleryRosterNameIndex, inspectGalleryJpeg,
  planGalleryImportItem, summarizeGalleryImport, type GalleryImportItem, type GalleryRosterPerson,
} from "@/lib/person-select/galleryClassify";
import { getSupabase } from "@/lib/supabase";

type Candidate = GalleryImportItem & { id: string; file: File };
type UploadResult = { id: string; status: "saved"; photo?: GalleryImportItem }
  | { id: string; status: "existing" } | { id: string; error: string; status?: never };
type UploadTicket = UploadResult | { id: string; status: "ready" } | { id: string; status: "upload"; bucket: string; storagePath: string; token: string };
const batchSize = 4;

async function photoMetadata(file: File) {
  let length = Math.min(128 * 1024, file.size);
  for (;;) {
    const metadata = inspectGalleryJpeg(new Uint8Array(await file.slice(0, length).arrayBuffer()));
    if (metadata.complete || length === file.size) return metadata;
    length = Math.min(file.size, length * 2);
  }
}

async function sendBatch<T extends { id: string }>(api: string, method: "POST" | "PATCH", files: Candidate[]) {
  const response = await fetch(api, {
    method, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files: files.map((item) => ({
      id: item.id, sourcePath: item.sourcePath, size: item.file.size, classification: galleryImportItemSignature(item),
    })) }),
  });
  const { results } = await readApiResponse<{ results: T[] }>(response, "행사 사진 올리기");
  return new Map(results.map((result) => [result.id, result]));
}

async function uploadBatch(api: string, files: Candidate[]): Promise<UploadResult[]> {
  const tickets = await sendBatch<UploadTicket>(api, "POST", files);
  const staged = await Promise.all(files.map(async (item) => {
    const ticket = tickets.get(item.id);
    if (ticket && "error" in ticket) return { result: ticket };
    if (!ticket) return { result: { id: item.id, error: "사진 올리기 정보를 받지 못했습니다." } };
    if (ticket.status === "existing" || ticket.status === "saved") return { result: ticket };
    if (ticket.status === "upload") {
      try {
        const original = item.file.slice(0, item.file.size, "image/jpeg");
        const { error } = await getSupabase().storage.from(ticket.bucket).uploadToSignedUrl(ticket.storagePath, ticket.token, original, {
          contentType: "image/jpeg", upsert: false,
        });
        if (error) return { result: { id: item.id, error: error.message || "원본 파일을 올리지 못했습니다." } };
      } catch {
        return { result: { id: item.id, error: "원본 업로드 연결이 끊겼습니다. 다시 시도해 주세요." } };
      }
    }
    return { item };
  }));
  const ready = staged.flatMap((entry) => entry.item ? [entry.item] : []);
  let saved = new Map<string, UploadResult>();
  let commitError = "사진 등록 결과를 확인하지 못했습니다.";
  if (ready.length) {
    try {
      saved = await sendBatch<UploadResult>(api, "PATCH", ready);
    } catch (error) {
      if (error instanceof Error) commitError = error.message;
    }
  }
  return staged.map((entry, index) => entry.result ?? saved.get(files[index].id) ?? { id: files[index].id, error: commitError });
}

export function PersonSelectGalleryFolderUpload({ eventId, eventSlug, onUploaded }: {
  eventId: string;
  eventSlug: string;
  onUploaded: () => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [folderName, setFolderName] = useState("");
  const [files, setFiles] = useState<Candidate[]>([]);
  const [scanIssues, setScanIssues] = useState<{ sourcePath: string; reason: string }[]>([]);
  const [results, setResults] = useState<Map<string, UploadResult>>(new Map());
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  const api = `/api/person-select/${eventId}/gallery/upload`;
  const summary = useMemo(() => summarizeGalleryImport(files, eventSlug), [eventSlug, files]);
  const existingCount = files.filter(({ id }) => results.get(id)?.status === "existing").length;
  const failed = files.flatMap((file) => {
    const result = results.get(file.id);
    return result && "error" in result ? [{ sourcePath: file.sourcePath, reason: result.error }] : [];
  });
  const pending = files.filter(({ heldReason, id }) => {
    const result = results.get(id);
    return !heldReason && (!result || "error" in result);
  });
  const uploadedSummary = useMemo(() => summarizeGalleryImport(files.flatMap((file) => {
    const result = results.get(file.id);
    return result?.status === "saved" ? [result.photo ?? file] : [];
  }), eventSlug), [eventSlug, files, results]);

  async function selectFolder(selection: FileList | null) {
    if (!selection?.length || busy) return;
    const photos = Array.from(selection).filter((file) => /\.jpe?g$/iu.test(file.name) && !file.name.startsWith("."));
    setFolderName(selection[0].webkitRelativePath.split("/")[0]);
    setFiles([]);
    setResults(new Map());
    setScanIssues([]);
    setError("");
    if (!photos.length) {
      setError("이 폴더에 올릴 JPG 사진이 없습니다.");
      return;
    }
    setBusy(true);
    setProgress(`사진 분류 중 0 / ${photos.length.toLocaleString()}장`);
    try {
      const response = await fetch(api, { cache: "no-store" });
      const { staffLabel, people } = await readApiResponse<{ staffLabel: string; people: GalleryRosterPerson[] }>(response, "갤러리 명단 불러오기");
      const roster = galleryRosterNameIndex(people);
      const candidates: Candidate[] = [];
      const issues: typeof scanIssues = [];
      const paths = new Set<string>();
      for (let offset = 0; offset < photos.length; offset += batchSize) {
        const batch = await Promise.all(photos.slice(offset, offset + batchSize).map(async (file) => {
          const path = file.webkitRelativePath;
          try {
            if (!path.includes("/")) throw new Error("상위 폴더를 통째로 선택해 주세요.");
            const metadata = await photoMetadata(file);
            if (!metadata.isJpeg || !metadata.complete) throw new Error("JPG 헤더를 읽지 못했습니다.");
            const classification = classifyGalleryPhotoLabel(path, metadata.xmpLabel, staffLabel);
            return { candidate: { ...planGalleryImportItem(path, classification, roster), id: crypto.randomUUID(), file } };
          } catch (cause) {
            return { issue: { sourcePath: path || file.name, reason: cause instanceof Error ? cause.message : "사진을 읽지 못했습니다." } };
          }
        }));
        for (const item of batch) {
          if (item.issue) { issues.push(item.issue); continue; }
          const candidate = item.candidate;
          if (paths.has(candidate.sourcePath)) {
            issues.push({ sourcePath: candidate.sourcePath, reason: "정규화한 경로가 겹치는 사진입니다." });
            continue;
          }
          paths.add(candidate.sourcePath);
          candidates.push(candidate);
        }
        setProgress(`사진 분류 중 ${Math.min(offset + batchSize, photos.length).toLocaleString()} / ${photos.length.toLocaleString()}장`);
      }
      setFiles(candidates);
      setScanIssues(issues);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "폴더를 미리 확인하지 못했습니다.");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function confirmUpload() {
    if (busy || !pending.length) return;
    setBusy(true);
    setError("");
    setProgress(`업로드 중 0 / ${pending.length.toLocaleString()}장`);
    let uploaded = false;
    try {
      for (let offset = 0; offset < pending.length; offset += batchSize) {
        const batch = pending.slice(offset, offset + batchSize);
        const next = await uploadBatch(api, batch).catch((cause) => batch.map(({ id }) => ({
          id, error: cause instanceof Error ? cause.message : "업로드를 진행하지 못했습니다.",
        })));
        setResults((previous) => new Map([...previous, ...next.map((result) => [result.id, result] as const)]));
        uploaded ||= next.some((result) => "status" in result && result.status === "saved");
        setProgress(`업로드 중 ${Math.min(offset + batchSize, pending.length).toLocaleString()} / ${pending.length.toLocaleString()}장`);
      }
      if (uploaded) await onUploaded();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "갤러리 목록을 갱신하지 못했습니다.");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  const held = [...summary.held, ...scanIssues];
  const showResults = results.size > 0;
  const counts = showResults ? uploadedSummary : summary;
  return <section className={`${styles.uploadCard} ${styles.galleryUpload}`}>
    <h2>행사 사진 폴더 올리기</h2>
    <p className={styles.summary}>포토존과 스케치 하위 폴더가 들어 있는 상위 폴더를 선택하세요. 파일명과 JPG에 저장된 라벨을 읽어 배정합니다.</p>
    <input ref={(node) => { input.current = node; node?.setAttribute("webkitdirectory", ""); }}
      type="file" multiple accept="image/jpeg,.jpg,.jpeg" className={styles.hiddenInput}
      onChange={(event) => { void selectFolder(event.currentTarget.files); event.currentTarget.value = ""; }} />
    <div className={styles.gallerySettingActions}>
      <button type="button" className={styles.secondary} disabled={busy} onClick={() => input.current?.click()}>
        <FolderOpen size={15} />{folderName ? "폴더 다시 선택" : "폴더 선택"}
      </button>
      {folderName ? <span className={styles.summary}>{folderName}</span> : null}
    </div>
    {progress ? <p className={styles.result} role="status">{progress}</p> : null}
    {error ? <p className={styles.warning} role="alert">{error}</p> : null}
    {files.length || scanIssues.length ? <div className={styles.gallerySettingSection}>
      <h3>{showResults ? "업로드 결과" : "배정 미리보기"}</h3>
      <p className={styles.summary}>JPG {(summary.fileCount + scanIssues.length).toLocaleString()}장
        {showResults ? ` · 등록 ${uploadedSummary.fileCount.toLocaleString()}장 · 이미 등록 ${existingCount.toLocaleString()}장 · 실패 ${failed.length.toLocaleString()}장`
          : ` · 업로드 가능 ${summary.readyCount.toLocaleString()}장`}
        {held.length ? ` · 보류 ${held.length.toLocaleString()}장` : ""}</p>
      <p className={styles.summary}>미배정 {counts.unassignedCount.toLocaleString()}장</p>
      <table className={styles.galleryUploadTable}>
        <thead><tr><th scope="col">사진 종류</th><th scope="col">장수</th></tr></thead>
        <tbody>{PERSON_SELECT_GALLERY_DISPLAY_KINDS
          .filter((kind) => kind !== GALLERY_STAFF_PHOTO_ZONE || counts.byDisplayKind[kind] > 0)
          .map((kind) => <tr key={kind}><td>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind]}</td><td>{counts.byDisplayKind[kind].toLocaleString()}</td></tr>)}</tbody>
      </table>
      {counts.byPerson.length ? <details open={!showResults}>
        <summary>참석자별 배정 · {counts.byPerson.length.toLocaleString()}명</summary>
        <div className={styles.galleryUploadList}><table className={styles.galleryUploadTable}>
          <thead><tr><th scope="col">참석자</th><th scope="col">장수</th></tr></thead>
          <tbody>{counts.byPerson.map((person) => <tr key={person.id}><td>{person.displayName}</td><td>{person.count.toLocaleString()}</td></tr>)}</tbody>
        </table></div>
      </details> : null}
      {summary.unmatchedNames.length ? <details open>
        <summary>미일치 이름 {summary.unmatchedNames.length.toLocaleString()}개</summary>
        <ul className={styles.galleryUploadList}>{summary.unmatchedNames.map((name) => <li key={name}>{name}</li>)}</ul>
      </details> : null}
      {held.length ? <details open>
        <summary>보류 파일 {held.length.toLocaleString()}장</summary>
        <ul className={styles.galleryUploadList}>{held.map(({ sourcePath, reason }, index) => <li key={`${sourcePath}:${index}`}>{sourcePath} · {reason}</li>)}</ul>
      </details> : null}
      {failed.length ? <details open>
        <summary>실패 파일 {failed.length.toLocaleString()}장</summary>
        <ul className={styles.galleryUploadList}>{failed.map(({ sourcePath, reason }) => <li key={sourcePath}>{sourcePath} · {reason}</li>)}</ul>
      </details> : null}
      {pending.length ? <div className={styles.formActions}>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => void confirmUpload()}>
          <Upload size={15} />{showResults ? "실패한 사진 다시 올리기" : "확정 업로드"} ({pending.length.toLocaleString()}장)
        </button>
      </div> : null}
    </div> : null}
  </section>;
}
