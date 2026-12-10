import { buildSavedBridgeRawCopy } from "@/lib/photo-bridge/rawCopyPayload";
import { listStandaloneLocalJpgs, listStandaloneNasJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { RAW_PHOTO_EXTENSIONS, SELECTABLE_IMAGE_EXTENSIONS } from "@/lib/photo/extensions";
import type { BridgeRawCopyIssue, BridgeRawCopyPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { normalizeRawBasename } from "@/lib/selectMatch/rawIndexRules";
import { parseFileNameQueries } from "@/lib/selectMatch/workspaceHelpers";

export function parseStandaloneRawNames(text: string) {
  const names = new Map<string, string>();
  for (const { raw, basenameLower, extLower } of parseFileNameQueries(text.normalize("NFC"))) {
    const hasPhotoExtension = extLower && (SELECTABLE_IMAGE_EXTENSIONS.has(extLower) || RAW_PHOTO_EXTENSIONS.has(extLower));
    const stem = normalizeRawBasename(hasPhotoExtension ? basenameLower : raw);
    if (!names.has(stem)) names.set(stem, raw);
  }
  return names;
}

function findNamedJpgs<T extends { name: string; path: string }>(files: T[], names: ReadonlyMap<string, string>, issues: BridgeRawCopyIssue[]) {
  const candidates = new Map<string, T[]>();
  for (const file of files) {
    const stem = normalizeRawBasename(file.name.replace(/\.jpe?g$/iu, ""));
    if (!names.has(stem)) continue;
    const matches = candidates.get(stem);
    if (matches) matches.push(file);
    else candidates.set(stem, [file]);
  }
  const matched: T[] = [];
  for (const [key, name] of names) {
    const matches = candidates.get(key) ?? [];
    if (matches.length === 1) matched.push(matches[0]);
    else issues.push({
      kind: matches.length ? "duplicate" : "missing",
      fileName: name,
      relativePath: name,
      detail: matches.length ? matches.map(({ path }) => path).join(" · ") : "작업 폴더에 일치하는 JPG가 없습니다.",
    });
  }
  return matched;
}

export async function prepareStandaloneRawCopy({
  selection, root, localPath: localFolderPath, nasPath, nasPhotoPaths, whole, names, signal,
}: {
  selection: BridgeSelectionRow | null;
  root: FileSystemDirectoryHandle | null;
  localPath?: string;
  nasPath?: string;
  nasPhotoPaths?: readonly string[];
  whole: boolean;
  names?: ReadonlyMap<string, string>;
  signal?: AbortSignal;
}): Promise<{ payload: BridgeRawCopyPayload; jpgIssues: BridgeRawCopyIssue[] }> {
  const localPath = nasPath ? undefined : localFolderPath;
  if (!names && !whole && selection) {
    const selectedFiles = selection.selected_files;
    const selectedSizes = { ...selection.selection_state.selectedSizes };
    const unread = selectedFiles.filter((file) => !selectedSizes[file]);
    if (unread.length && localPath && root) {
      for (const { path, handle } of await listStandaloneLocalJpgs(root, unread)) {
        selectedSizes[path.normalize("NFC")] = (await handle.getFile()).size;
      }
    } else if (unread.length && !localPath && nasPath) {
      const missingSizes = new Set(unread);
      for (const { path, size } of await listStandaloneNasJpgs(nasPath, signal)) {
        const key = path.normalize("NFC");
        if (missingSizes.has(key)) selectedSizes[key] = size;
      }
    }
    const payload = buildSavedBridgeRawCopy({
      ...selection, nas_path: nasPath ?? selection.nas_path,
      selection_state: { ...selection.selection_state, selectedSizes },
    }, localPath);
    if (nasPath && nasPhotoPaths?.length === payload.selectedJpgs.length) {
      payload.selectedJpgs = payload.selectedJpgs.map((jpg, index) => {
        const relativePath = nasPhotoPaths[index];
        return { ...jpg, relativePath, name: relativePath.split("/").at(-1)! };
      });
    }
    return { payload, jpgIssues: [] };
  }
  const directory = localPath || nasPath;
  const folderName = directory?.split("/").at(-1);
  if (!directory || !folderName) throw new Error("작업 폴더를 확인할 수 없습니다.");
  if (!whole && !names) throw new Error("먼저 Bridge에서 RAW 매칭할 사진을 골라 주세요.");
  if (names?.size === 0) throw new Error("RAW 매칭에 사용할 파일명을 입력해 주세요.");
  if (names && names.size > 10_000) throw new Error("한 번에 RAW 매칭할 파일명은 10,000개 이하로 나눠 주세요.");
  const selectedJpgs: BridgeRawCopyPayload["selectedJpgs"] = [];
  const jpgIssues: BridgeRawCopyIssue[] = [];
  const selectJpgs = <T extends { name: string; path: string },>(files: T[]) =>
    names ? findNamedJpgs(files, names, jpgIssues) : files;
  if (localPath) {
    if (!root) throw new Error("이 브라우저에서 원본 폴더 접근 권한을 다시 연결해 주세요.");
    for (const { path, name, handle } of selectJpgs(await listStandaloneLocalJpgs(root))) {
      signal?.throwIfAborted();
      const file = await handle.getFile();
      selectedJpgs.push({ name, relativePath: path, size: file.size, captureTimeMs: null });
    }
  } else {
    for (const { path, name, size } of selectJpgs(await listStandaloneNasJpgs(directory, signal))) {
      selectedJpgs.push({ name, relativePath: path, size, captureTimeMs: null });
    }
  }
  if (!selectedJpgs.length && !names) throw new Error("RAW 매칭에 사용할 JPG를 찾지 못했습니다.");
  if (selectedJpgs.length > 10_000) throw new Error("한 번에 RAW 매칭할 JPG는 10,000장 이하로 나눠 주세요.");
  return {
    jpgIssues,
    payload: {
      sourceKind: localPath ? "local" : "nas",
      jpgRoot: { kind: "raw", projectKey: selection?.folder_key ?? directory, folderName, relativePath: directory },
      selectedJpgs,
    },
  };
}
