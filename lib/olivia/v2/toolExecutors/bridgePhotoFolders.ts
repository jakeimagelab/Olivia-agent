import type { SupabaseClient } from "@supabase/supabase-js";
import type { BridgePhotoTask } from "@/lib/photo-bridge/chatPhotoTask";
import type { OliviaContextSnapshot } from "@/lib/olivia/v2/types";
import { readBridgeSelection } from "@/lib/photo-bridge/node/sharedSelectionStorage";
import { nasBridgeSelectionKey, type BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { createPersonSelectRemoteDataSource, createRemoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import type { RemoteNasEntry } from "@/lib/remote-nas/types";
import { internalFetcher } from "./http";

const backupNas = createPersonSelectRemoteDataSource({ fetcher: internalFetcher, timeoutMs: 18_000 });
const workstation = createRemoteWorkerNasDataSource({ fetcher: internalFetcher, timeoutMs: 18_000 });
const jpgDirectory = /^(?:jpg\s*전체|jpe?g)$/iu;
const shootDatePrefix = /^(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?=[\s_\-\p{L}(]|$)/u;
const recentNames = new Set(["어제", "오늘", "아까", "지난번", "방금"]);
const columns = "id,folder_key,nas_path,local_label,client_id,workflow_run_id,updated_at";

type SavedFolder = Pick<BridgeSelectionRow, "folder_key" | "nas_path" | "local_label" | "client_id" | "workflow_run_id" | "id" | "updated_at">;

export type BridgePhotoFolder = {
  key: string;
  label: string;
  nasPath?: string;
  selectionId?: string;
  updatedAt?: string;
  clientId?: string;
  workflowRunId?: string;
  searchNames?: string[];
  sourceTool?: OliviaContextSnapshot["photoTool"];
};

export type ResolvedBridgePhotoFolder = BridgePhotoFolder & {
  row: BridgeSelectionRow | null;
  projectPath?: string;
  localPath?: string;
  localKey?: string;
};

const fold = (name: string) => name.normalize("NFC").toLocaleLowerCase("ko-KR").replace(/[\s_()\-]+/gu, "");
const parts = (path: string) => path.split("/").map((part) => part.trim()).filter(Boolean);

export function bridgeProjectPath(path: string) {
  const segments = path.split("/");
  const shoot = segments.findIndex((segment) => shootDatePrefix.test(segment));
  const jpg = segments.findIndex((segment) => jpgDirectory.test(segment));
  const last = shoot >= 0 ? shoot + 1 : jpg >= 1 ? jpg : segments.length;
  return segments.slice(0, last).join("/");
}

function savedFolder(row: SavedFolder): BridgePhotoFolder {
  return {
    key: row.folder_key, label: row.local_label, nasPath: row.nas_path ?? undefined,
    selectionId: row.id, updatedAt: row.updated_at, clientId: row.client_id ?? undefined, workflowRunId: row.workflow_run_id ?? undefined,
  };
}

function nasFolder(entry: RemoteNasEntry): BridgePhotoFolder {
  const nasPath = normalizeRemoteNasRelativePath(entry.path);
  return { key: nasBridgeSelectionKey(nasPath), label: entry.displayName, nasPath };
}

export function matchBridgePhotoFolders(query: string, folders: readonly BridgePhotoFolder[], task: BridgePhotoTask["task"]) {
  const key = fold(query);
  if (key.length < 2) return [];
  const ranked = folders.flatMap((folder) => {
    const path = folder.nasPath ?? folder.key.replace(/^local:[^/]+\//u, "");
    const targetPath = bridgeProjectPath(path);
    const names = [folder.label, ...parts(folder.label), path, parts(targetPath).at(-1) ?? "", ...(folder.searchNames ?? [])].map(fold);
    const rank = names.includes(key) ? 2 : names.some((name) => name.includes(key)) ? 1 : 0;
    if (!rank) return [];
    const direct = fold(path) === key || fold(parts(path).at(-1) ?? "") === key;
    const prefersJpg = ["raw-match", "resize", "rename", "gallery-send", "retouch", "tcut"].includes(task);
    const preference = direct && query.includes("/") ? 4
      : prefersJpg && jpgDirectory.test(parts(path).at(-1) ?? "") ? 3 : targetPath === path ? 2 : 1;
    const identity = folder.nasPath ? fold(targetPath) : folder.key;
    return [{ folder, rank, identity, preference }];
  });
  const bestRank = Math.max(0, ...ranked.map(({ rank }) => rank));
  const preferred = ranked.filter(({ rank }) => rank === bestRank)
    .sort((a, b) => b.preference - a.preference || (b.folder.updatedAt ?? "").localeCompare(a.folder.updatedAt ?? ""));
  return [...new Map(preferred.toReversed().map(({ identity, folder }) => [identity, folder])).values()].reverse();
}

export async function recentBridgePhotoFolders(db: SupabaseClient, signal: AbortSignal) {
  const { data, error } = await db.from("bridge_selections").select("local_label")
    .order("updated_at", { ascending: false }).limit(20)
    .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(1_500)]));
  if (error) throw error;
  return (data ?? []).map(({ local_label }) => local_label).filter((label): label is string => typeof label === "string").map((label) => label.slice(0, 512));
}

async function listSavedFolders(db: SupabaseClient) {
  const rows: SavedFolder[] = [];
  const pageSize = 250;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await db.from("bridge_selections").select(columns)
      .order("updated_at", { ascending: false }).order("id").range(start, start + pageSize - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return rows.map(savedFolder);
  }
}

async function listNasProjects(query: string) {
  const signal = AbortSignal.timeout(42_000);
  const options = { foldersOnly: true, signal };
  const root = await backupNas.listRoot(options);
  const drives = root.entries.filter((entry) => entry.kind === "directory" && fold(entry.displayName) === "backupraid");
  const roots = await Promise.all(drives.map(async (drive) => {
    const driveRoot = await backupNas.listFolder(drive.path, options);
    return driveRoot.entries.find((entry) => entry.kind === "directory" && fold(entry.name) === "projects");
  }));
  const folders: BridgePhotoFolder[] = [];
  const yearInQuery = query.match(/\b20\d{2}(?=\/|년|\s+\d{4})/u)?.[0];
  for (const projectRoot of roots) {
    if (!projectRoot) continue;
    const { entries } = await backupNas.listFolder(projectRoot.path, options);
    const years = entries.filter((entry) => entry.kind === "directory" && /^20\d{2}$/u.test(entry.name)
      && (!yearInQuery || entry.name === yearInQuery));
    for (let index = 0; index < years.length; index += 4) {
      const results = await Promise.allSettled(years.slice(index, index + 4).map((year) => backupNas.listFolder(year.path, options)));
      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        folders.push(...result.value.entries.filter((entry) => entry.kind === "directory").map(nasFolder));
      }
    }
  }
  return folders;
}

type LinkedFolder = {
  source_relative_path: string;
  project_name: string;
  workflow_run_id: string;
  workflow_runs: { client_id?: string; client_name?: string; project_name?: string } | null;
};

async function listLinkedFolders(db: SupabaseClient) {
  const output: BridgePhotoFolder[] = [];
  const pageSize = 250;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await db.from("photo_storage_projects")
      .select("source_relative_path,project_name,workflow_run_id,workflow_runs!photo_storage_projects_workflow_run_id_fkey(client_id,client_name,project_name)")
      .not("workflow_run_id", "is", null).order("id").range(start, start + pageSize - 1);
    if (error) throw error;
    for (const project of (data ?? []) as unknown as LinkedFolder[]) {
      const nasPath = normalizeRemoteNasRelativePath(project.source_relative_path);
      if (!nasPath) continue;
      output.push({
        key: nasBridgeSelectionKey(nasPath), label: project.project_name, nasPath,
        workflowRunId: project.workflow_run_id, clientId: project.workflow_runs?.client_id,
        searchNames: [project.workflow_runs?.client_name, project.workflow_runs?.project_name].filter((name): name is string => Boolean(name)),
      });
    }
    if (!data || data.length < pageSize) return output;
  }
}

export type BridgeFolderSearchSources = {
  saved: () => Promise<BridgePhotoFolder[]>;
  nas: (query: string) => Promise<BridgePhotoFolder[]>;
  linked: () => Promise<BridgePhotoFolder[]>;
};

export async function findNamedBridgePhotoFolders(request: BridgePhotoTask, sources: BridgeFolderSearchSources) {
  const query = request.folder?.trim();
  if (!query) return [];
  const saved = await sources.saved();
  if (recentNames.has(query)) {
    if (query !== "어제" && query !== "오늘") return saved.slice(0, 1);
    const koreanDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });
    const target = koreanDate.format(Date.now() - (query === "어제" ? 86_400_000 : 0));
    const recent = saved.find((folder) => folder.updatedAt && Number.isFinite(Date.parse(folder.updatedAt))
      && koreanDate.format(Date.parse(folder.updatedAt)) === target);
    if (recent) return [recent];
    const date = target.replace(/-/g, "").slice(-4);
    const projects = await sources.nas(date).catch(() => []);
    return matchBridgePhotoFolders(date, projects, request.task);
  }
  const fromSaved = matchBridgePhotoFolders(query, saved, request.task);
  if (fromSaved.length) return fromSaved;
  const nas = await sources.nas(query).catch((error: unknown) => {
    console.warn("[bridge-photo] NAS folder catalog", error);
    return [];
  });
  const fromNas = matchBridgePhotoFolders(query, nas, request.task);
  if (fromNas.length) return fromNas;
  return matchBridgePhotoFolders(query, await sources.linked(), request.task);
}

/** RAW matching without its own star or color condition works on the photos picked in Bridge. */
function rawMatchUsesPicks({ task, filter, runOpenTool }: BridgePhotoTask) {
  return task === "raw-match" && !runOpenTool && filter.mode !== "all" && !filter.rating && !filter.color && !filter.source;
}

function isSameShoot(folder: BridgePhotoFolder, liveKey: string) {
  const project = (key: string) => bridgeProjectPath(key.replace(/^(?:nas:|local:[^/]+\/)/u, ""));
  const [found, live] = [project(folder.key), project(liveKey)];
  if (folder.key.startsWith("nas:") && liveKey.startsWith("nas:")) return fold(found) === fold(live);
  // A folder opened directly as "JPG전체" does not say which shoot it belongs to.
  const [foundName, liveName] = [found, live].map((path) => parts(path).at(-1) ?? "");
  return folder.key === liveKey || !jpgDirectory.test(liveName) && fold(foundName) === fold(liveName);
}

export async function bridgePhotoFolderCandidates(db: SupabaseClient, context: OliviaContextSnapshot, request: BridgePhotoTask) {
  const open = context.photoTool;
  const openFolder: BridgePhotoFolder | undefined = open ? {
    key: open.folderKey, label: open.label, selectionId: open.selectionId,
    nasPath: open.folderKey.startsWith("nas:") ? open.folderKey.slice(4) : undefined, sourceTool: open,
  } : undefined;
  const live = context.bridgeSelection;
  const livePicks = live?.selectedCount && rawMatchUsesPicks(request) ? live : undefined;
  const named = request.folder?.trim();
  if (named) {
    const found = await findNamedBridgePhotoFolders(request, {
      saved: async () => {
        const saved = await listSavedFolders(db);
        return openFolder && !saved.some(({ key }) => key === openFolder.key) ? [...saved, openFolder] : saved;
      },
      nas: async (query) => {
        const [backups, current] = await Promise.allSettled([listNasProjects(query), workstation.listRoot({ foldersOnly: true })]);
        if (backups.status === "rejected") console.warn("[bridge-photo] backup catalog", backups.reason);
        const projects = backups.status === "fulfilled" ? backups.value : [];
        if (matchBridgePhotoFolders(query, projects, request.task).length) return projects;
        if (current.status === "rejected") console.warn("[bridge-photo] workstation catalog", current.reason);
        return current.status === "fulfilled" ? current.value.entries.filter((entry) => entry.kind === "directory").map(nasFolder) : [];
      },
      linked: () => listLinkedFolders(db),
    });
    // The saved shoot can have several folders. Use the one whose photos are picked on screen.
    if (!livePicks || named.includes("/") || !found.some((folder) => isSameShoot(folder, livePicks.folderKey))) return found;
  } else if (openFolder) {
    const usesBridgeSelection = request.filter.mode === "selection" && Boolean(live?.selectedCount)
      || livePicks && livePicks.folderKey !== openFolder.key
        && !(await readBridgeSelection(db, { folderKey: openFolder.key }))?.selected_files.length;
    if (!usesBridgeSelection) return [openFolder];
  }
  const row = await readBridgeSelection(db, live ? { folderKey: live.folderKey } : { latest: true });
  const requiresSelection = request.filter.mode === "selection" && !["jpg-prep", "classification-review", "customer-import"].includes(request.task);
  if (live && requiresSelection && (!row || live.selectionId && row.id !== live.selectionId)) {
    throw new Error("현재 Bridge 셀렉을 확인할 수 없습니다. 폴더를 다시 열고 저장해 주세요.");
  }
  if (row) return [savedFolder(row)];
  return live ? [{ key: live.folderKey, nasPath: live.folderKey.startsWith("nas:") ? live.folderKey.slice(4) : undefined,
    label: live.localPath?.split("/").at(-1) ?? live.nasPath?.split("/").at(-1) ?? live.folderKey }] : [];
}

export function bridgeNasFolderSource(path: string) {
  return /^root-\d+(?:\/|$)/u.test(path) ? backupNas : workstation;
}

export async function resolveChosenBridgeFolder(db: SupabaseClient, candidate: BridgePhotoFolder, context: OliviaContextSnapshot, request: BridgePhotoTask) {
  const row = await readBridgeSelection(db, { folderKey: candidate.key });
  if (candidate.selectionId && row?.id !== candidate.selectionId) throw new Error("저장한 셀렉이 바뀌었습니다. 다시 요청해 주세요.");
  const live = context.bridgeSelection?.folderKey === candidate.key ? context.bridgeSelection : undefined;
  const sourceTool = candidate.sourceTool ?? (context.photoTool?.folderKey === candidate.key ? context.photoTool : undefined);
  const folder = row ? { ...candidate, ...savedFolder(row) } : candidate;
  const requiresSelection = (request.filter.mode === "selection" || request.filter.mode === "auto" && !request.filter.rating && !request.filter.color)
    && !["jpg-prep", "classification-review", "customer-import", "raw-match"].includes(request.task);
  if (live?.syncPending && requiresSelection) {
    throw new Error("Bridge 셀렉을 저장하는 중입니다. 저장이 끝난 뒤 다시 요청해 주세요.");
  }
  if (requiresSelection && live?.selectionId && row?.selected_files.length !== live.selectedCount) {
    throw new Error("Bridge에서 바뀐 셀렉을 저장한 뒤 다시 요청해 주세요.");
  }
  // A late save must not look like an empty selection.
  if (live?.selectedCount && rawMatchUsesPicks(request) && (row?.selected_files.length ?? 0) < live.selectedCount) {
    throw new Error(`Bridge에서 고른 ${live.selectedCount.toLocaleString("ko-KR")}장이 아직 저장되지 않았습니다. 잠시 뒤 다시 요청해 주세요.`);
  }
  const nasPath = folder.nasPath;
  const projectPath = nasPath ? bridgeProjectPath(nasPath) : undefined;
  const localPath = /^local:[^/]+\/(.+)$/u.exec(sourceTool?.localKey ?? "")?.[1] ?? (live?.localPath && row?.local_label.split(" / ").join("/") === live.localPath
    ? live.localPath : /^local:[^/]+\/(.+)$/u.exec(candidate.key)?.[1]);
  const localKey = sourceTool?.localKey ?? (candidate.key.startsWith("local:") ? candidate.key
    : localPath && live?.localFolderKey?.endsWith(`/${localPath}`) ? live.localFolderKey : undefined);
  return { ...folder, sourceTool, nasPath, row, projectPath, localPath, localKey } satisfies ResolvedBridgePhotoFolder;
}
