import type { SupabaseClient } from "@supabase/supabase-js";
import { confirmsWholeBridgeFolder, type BridgePhotoIntent } from "@/lib/olivia/capabilities/bridgePhotoIntent";
import type { OliviaContextSnapshot } from "@/lib/olivia/v2/types";
import { BRIDGE_COLOR_LABELS } from "@/lib/photo-bridge/labels";
import { bridgePhotoToolHref } from "@/lib/photo-bridge/photoToolLink";
import { enqueueSavedBridgeRawCopy } from "@/lib/photo-bridge/node/savedRawCopy";
import { readBridgeSelection } from "@/lib/photo-bridge/node/sharedSelectionStorage";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { startPhotoSourcePreparation } from "@/lib/photo-storage/nasClassifyHandoff";

const operationLabels: Record<BridgePhotoIntent, string> = {
  "jpg-prep": "JPG 정리", "raw-match": "RAW 매칭", resize: "리사이즈", rename: "이름변경",
};

type WholeFolderConfirmation = { intent: "resize" | "rename"; id: string; updatedAt: string; expiresAt: number };

export function getWholeBridgeFolderConfirmation(metadata: unknown, message: string): WholeFolderConfirmation | undefined {
  if (!confirmsWholeBridgeFolder(message) || !metadata || typeof metadata !== "object") return undefined;
  const value = metadata as Partial<WholeFolderConfirmation>;
  if ((value.intent !== "resize" && value.intent !== "rename") || typeof value.id !== "string"
    || typeof value.updatedAt !== "string" || typeof value.expiresAt !== "number" || value.expiresAt < Date.now()) return undefined;
  return value as WholeFolderConfirmation;
}

export async function resolveBridgePhotoTarget(db: SupabaseClient, context: OliviaContextSnapshot, approval?: WholeFolderConfirmation, allowUnreadyMarks = false) {
  if (approval) {
    const row = await readBridgeSelection(db, { id: approval.id });
    return row?.updated_at === approval.updatedAt ? row : null;
  }
  const live = context.bridgeSelection;
  if (live?.syncPending && !allowUnreadyMarks) return null;
  const row = await readBridgeSelection(db, live ? { folderKey: live.folderKey } : { latest: true });
  if (live?.selectionId && row?.id !== live.selectionId) return null;
  return row;
}

export function planBridgePhotoOperation(
  intent: BridgePhotoIntent, row: BridgeSelectionRow, wholeFolder = false,
  activeBridge?: OliviaContextSnapshot["bridgeSelection"],
) {
  const location = row.local_label.normalize("NFC");
  const label = operationLabels[intent];
  const size = row.selected_files.length;
  const all = intent === "jpg-prep" || wholeFolder;
  const savedLocalPath = row.local_label.split(" / ").join("/");
  const liveLocalPath = activeBridge?.folderKey === row.folder_key && activeBridge.localPath === savedLocalPath
    ? savedLocalPath : undefined;
  const criteria = row.selection_state.criteria;
  const source = row.source === "both" ? "올리비아·어도비" : row.source === "adobe" ? "어도비" : "올리비아";
  const filter = [criteria.rating && `★${criteria.rating}`, criteria.color && BRIDGE_COLOR_LABELS[criteria.color].name].filter(Boolean).join(" · ");
  const count = all ? row.selection_state.fileCount : size;
  const target = all ? `폴더 전체${count === undefined ? "" : ` (목록 JPG ${count.toLocaleString("ko-KR")}장)`}`
    : `${filter || source} ${size.toLocaleString("ko-KR")}장`;
  const heading = `“${location}” ${target} ${label}`;
  if (!all && size === 0) {
    if (intent === "raw-match") return { message: `“${location}”에 고른 사진이 없습니다. Bridge에서 별점이나 컬러로 고른 뒤 RAW 매칭을 요청해 주세요.` };
    if (intent === "resize" || intent === "rename") {
      const confirmation: WholeFolderConfirmation = { intent, id: row.id, updatedAt: row.updated_at, expiresAt: Date.now() + 10 * 60_000 };
      return { message: `“${location}”에 고른 사진이 없습니다. 폴더 전체를 ${label}할까요? “전체로 진행”이라고 답하면 작업을 엽니다.`, confirmation };
    }
  }

  const localJpgRequest = intent === "jpg-prep" && row.folder_key.startsWith("local:") && !row.nas_path
    ? crypto.randomUUID()
    : undefined;
  return {
    message: intent === "raw-match" ? `${heading} 실행 가능 여부를 확인합니다.`
      : intent === "jpg-prep" ? `${heading} 작업을 시작합니다.` : `${heading} 작업을 엽니다.`,
    href: bridgePhotoToolHref(intent, { folderKey: row.folder_key, selectionId: row.id, wholeFolder: all, run: localJpgRequest }),
    authorizeLocalJpgPrep: Boolean(localJpgRequest),
    execute: async (db: SupabaseClient) => {
      if (intent === "raw-match") {
        const job = await enqueueSavedBridgeRawCopy(db, row, liveLocalPath);
        return { jobId: job.id, summary: "RAW 매칭 작업을 대기열에 등록했습니다." };
      }
      if (intent === "jpg-prep" && row.nas_path) {
        const project = await startPhotoSourcePreparation(db, {
          folderName: row.nas_path, jpgCount: row.selection_state.fileCount, approvedBy: "olivia-chat",
        });
        return { projectId: project.id, summary: "Mac Studio에 JPG 정리를 요청했습니다." };
      }
      return null;
    },
  };
}
