import { joinRemoteNasPath } from "@/lib/remote-nas/path";
import { scanBridgeFolder } from "@/lib/photo-bridge/bridgeFiles";
import {
  findBridgeNasFolderLink, readBridgeFolderTrail, readBridgeLocalFolderSnapshot, readBridgeNasFolderLinks, readBridgeRecentFolders,
  saveBridgeLocalFolderSnapshot,
} from "@/lib/photo-bridge/recentFolder";
import { localBridgeSelectionKey, nasBridgeSelectionKey, type BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { readLocalChatScope } from "@/lib/photo-bridge/chatPhotoLocalScope";
import type { BridgePhotoToolTarget, BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";

async function savedScopeForFolder(folderKey: string) {
  const response = await fetch(`/api/bridge/selections?folderKey=${encodeURIComponent(folderKey)}`, { cache: "no-store" });
  if (!response.ok) return null;
  const body = await response.json() as { selection?: BridgeSelectionRow | null };
  return body.selection ?? null;
}

export async function droppedPhotoToolTarget(root: FileSystemDirectoryHandle, tool: BridgeStandaloneTool): Promise<BridgePhotoToolTarget> {
  const [snapshot, current, recent, links] = await Promise.all([
    readBridgeLocalFolderSnapshot(root).catch(() => null),
    readBridgeFolderTrail().catch(() => null),
    readBridgeRecentFolders().catch(() => []),
    readBridgeNasFolderLinks().catch(() => []),
  ]);
  const trails = [current, ...recent.map(({ trail }) => trail)];
  let segments = [root.name];
  for (const trail of trails) {
    if (!trail?.length) continue;
    const handle = trail.at(-1)!.handle;
    if (handle === root || await root.isSameEntry(handle).catch(() => false)) {
      segments = trail.map(({ name }) => name);
      break;
    }
    const relative = await trail[0].handle.resolve(root).catch(() => null);
    if (relative) {
      segments = [trail[0].name, ...relative];
      break;
    }
  }
  const identity = snapshot?.id ?? crypto.randomUUID();
  const localPath = segments.join("/");
  const localKey = localBridgeSelectionKey(identity, segments);
  const nas = await findBridgeNasFolderLink(root, links).catch(() => undefined);
  const nasPath = nas?.childNames.reduce(joinRemoteNasPath, nas.selection.path);
  const folderKey = nasPath ? nasBridgeSelectionKey(nasPath) : localKey;
  const existing = snapshot || nas ? await savedScopeForFolder(folderKey).catch(() => null) : null;
  const target = { folderKey, root, localPath, localKey, nasPath, row: existing };
  if (tool !== "raw-match" && tool !== "customer-import") return target;

  const empty: BridgeSelectionRow = {
    id: "", folder_key: folderKey, local_label: segments.join(" / "), nas_path: nasPath ?? null,
    workflow_run_id: null, client_id: null, source: "adobe", selected_files: [], excluded: [],
    ratings: {}, color_labels: {}, updated_at: "",
    selection_state: {
      criteria: { view: "all", rating: null, color: null }, manual: [], removed: [],
      oliviaRatings: {}, adobeRatings: {}, ratingEdits: {}, oliviaColors: {}, adobeColors: {},
    },
  };
  if (tool === "customer-import") {
    if (!snapshot) {
      const scan = await scanBridgeFolder(root, localPath, { includeNestedJpgs: true, deferSidecarReads: true });
      await saveBridgeLocalFolderSnapshot({
        id: identity, directory: root, directoryName: root.name.normalize("NFC"),
        nestedJpgs: true, openedAt: Date.now(), scan, marks: {},
      });
    }
    return { ...target, row: existing ?? empty };
  }
  if (existing) return target;
  const scope = await readLocalChatScope(root, { filter: { mode: "auto", source: "adobe" }, localMarks: true }, null, false, { allowEmpty: true });
  return { ...target, row: {
    ...empty, selected_files: scope.paths, selection_state: { ...empty.selection_state, selectedSizes: scope.sizes },
  } };
}
