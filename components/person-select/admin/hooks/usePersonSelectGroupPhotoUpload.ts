"use client";

import { useEffect, useRef, useState } from "react";

import { readApiResponse } from "@/lib/http/apiResponse";
import { isPersonSelectJpegFile } from "@/lib/person-select/localImportRecords";
import { getSupabase } from "@/lib/supabase";

const GROUP_PHOTO_MAX_BYTES = 50 * 1024 * 1024;
const GROUP_PHOTO_BATCH_SIZE = 4;

type UploadTicket =
  | { ok: true; status: "existing" | "ready" }
  | { ok: true; status: "upload"; bucket: "person-select"; storagePath: string; token: string };

type UploadResult = { ok: true; status: "saved" | "existing" };

type UploadProgress = {
  eventId: string;
  total: number;
  saved: number;
  existing: number;
  failed: number;
  busy: boolean;
  error: string;
};

async function uploadPhoto(api: string, file: File, relativePath: string) {
  if (file.size < 3 || file.size > GROUP_PHOTO_MAX_BYTES) {
    throw new Error("50MB 이하의 JPG 파일을 선택해 주세요.");
  }
  const header = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  if (header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) {
    throw new Error("JPG 사진 파일을 읽을 수 없어요.");
  }

  const request = {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ relativePath, size: file.size }),
  };
  const ticket = await readApiResponse<UploadTicket>(await fetch(api, { ...request, method: "POST" }), "단체사진 올리기");
  if (ticket.status === "existing") return ticket.status;
  if (ticket.status === "upload") {
    const original = file.type === "image/jpeg" ? file : file.slice(0, file.size, "image/jpeg");
    const { error } = await getSupabase().storage.from(ticket.bucket).uploadToSignedUrl(
      ticket.storagePath, ticket.token, original, { contentType: "image/jpeg", upsert: false },
    );
    if (error && error.status !== 409 && error.statusCode !== "409" && !/duplicate|already exists/i.test(error.message)) {
      throw new Error("사진을 전송하지 못했어요. 네트워크를 확인하고 다시 시도해 주세요.");
    }
  }
  const result = await readApiResponse<UploadResult>(await fetch(api, { ...request, method: "PATCH" }), "단체사진 등록");
  return result.status;
}

export function usePersonSelectGroupPhotoUpload(eventId: string, onUploaded: () => Promise<void>) {
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const activeEventId = useRef(eventId);
  const uploading = useRef(false);

  useEffect(() => {
    activeEventId.current = eventId;
  }, [eventId]);

  async function selectFolder(selection: FileList | null) {
    if (!selection?.length || uploading.current) return;

    const files = Array.from(selection).flatMap((file) => {
      const relativePath = (file.webkitRelativePath || file.name).normalize("NFC");
      if (!isPersonSelectJpegFile(file.name) || relativePath.split("/").some((part) => part.startsWith("."))) return [];
      return [{ file, relativePath }];
    });
    const status: UploadProgress = { eventId, total: files.length, saved: 0, existing: 0, failed: 0, busy: true, error: "" };
    if (!files.length) {
      setProgress({ ...status, busy: false, error: "이 폴더에 올릴 JPG 사진이 없어요." });
      return;
    }

    const api = `/api/person-select/${encodeURIComponent(eventId)}/group-photos`;
    uploading.current = true;
    setProgress({ ...status });
    try {
      for (let index = 0; index < files.length; index += GROUP_PHOTO_BATCH_SIZE) {
        const batch = files.slice(index, index + GROUP_PHOTO_BATCH_SIZE);
        const results = await Promise.allSettled(batch.map(({ file, relativePath }) => uploadPhoto(api, file, relativePath)));
        results.forEach((result, batchIndex) => {
          if (result.status === "fulfilled") {
            status[result.value] += 1;
            return;
          }
          status.failed += 1;
          if (!status.error) {
            const reason = result.reason instanceof Error ? result.reason.message : "다시 시도해 주세요.";
            status.error = `${batch[batchIndex].file.name} · ${reason}`;
          }
        });
        setProgress({ ...status });
      }
      if (status.saved && activeEventId.current === eventId) {
        try {
          await onUploaded();
        } catch {
          status.error ||= "사진을 올렸어요. 목록을 갱신하려면 화면을 새로고침해 주세요.";
        }
      }
    } finally {
      uploading.current = false;
      setProgress({ ...status, busy: false });
    }
  }

  return { progress: progress?.eventId === eventId ? progress : null, selectFolder, busy: progress?.busy ?? false };
}
