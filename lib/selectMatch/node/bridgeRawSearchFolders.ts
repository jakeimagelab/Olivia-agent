import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import { getPersonSelectRoots } from "@/lib/person-select/sourceRoots";
import { isHiddenSystemFile } from "@/lib/photo/extensions";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import { BRIDGE_RAW_STORAGE_ROOT } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { normalizeRawSearchFolderLookup } from "@/lib/selectMatch/rawSearchFolderLookup";
import { existingAllowedRoots, RawMatchRootMissingError, resolveWorkerRootByLocator } from "./rawMatchPathResolution";

function containsPath(root: string, directory: string) {
  const relative = path.relative(root.normalize("NFC"), directory.normalize("NFC"));
  return relative !== ".." && !relative.startsWith("../") && !path.isAbsolute(relative);
}

async function resolveDirectory(directory: string, roots: readonly string[]) {
  if (!path.isAbsolute(directory) || !roots.some((root) => containsPath(root, directory))) {
    throw new Error("RAW 찾을 폴더가 워커의 사진 저장소 밖에 있습니다.");
  }
  const info = await lstat(directory).catch(() => null);
  if (!info?.isDirectory()) throw new Error("워커에서 RAW 찾을 폴더를 열지 못했습니다. 연결과 경로를 확인해 주세요.");
  const canonical = await realpath(directory);
  if (canonical.normalize("NFC") !== directory.normalize("NFC")) {
    throw new Error("선택한 RAW 폴더가 다른 경로를 가리킵니다.");
  }
  return canonical;
}

async function photoStorageRoots() {
  const configured = await existingAllowedRoots(process.env);
  const known = await Promise.all(getPersonSelectRoots().map(async ({ path: location }) => {
    const metadata = await lstat(location).catch(() => null);
    return metadata?.isDirectory() ? realpath(location).catch(() => undefined) : undefined;
  }));
  const volumes = configured.includes("/Volumes")
    ? await readdir("/Volumes", { withFileTypes: true }).catch(() => []) : [];
  const mounted = volumes.filter((entry) => entry.isDirectory() && !isHiddenSystemFile(entry.name))
    .map((entry) => path.join("/Volumes", entry.name));
  return [...new Set([...configured, ...known, ...mounted])].filter((directory): directory is string =>
    Boolean(directory && directory !== "/" && directory !== "/Volumes"));
}

export async function resolveBridgeRawSearchDirectory(directory: string) {
  return resolveDirectory(directory, await photoStorageRoots());
}

function storageId(root: string) {
  return "drive-" + createHash("sha256").update(root.normalize("NFC")).digest("hex").slice(0, 20);
}

export async function lookupBridgeRawSearchFolder(request: unknown): Promise<{
  mode: "raw-search-drop"; selection: RemoteNasSelection | null;
}> {
  const { folderName, samples } = normalizeRawSearchFolderLookup(request);
  const signal = AbortSignal.timeout(25_000);
  const roots = await photoStorageRoots();
  try {
    const found = await resolveWorkerRootByLocator({ projectKey: folderName, folderName, kind: "raw" }, roots,
      "드롭한 RAW 폴더", samples.map(({ relativePath, size, headerSha256 }) => ({
        relativePath, expectedSize: size, expectedCaptureTimeMs: null, expectedHeaderSha256: headerSha256,
      })), { dropLookupSignal: signal });
    const workerPath = await resolveDirectory(found, roots);
    const root = roots.filter((location) => containsPath(location, workerPath)).sort((a, b) => b.length - a.length)[0];
    const relative = path.relative(root, workerPath);
    return {
      mode: "raw-search-drop",
      selection: {
        path: path.join(storageId(root), relative),
        displayPath: path.join(path.basename(root), relative).normalize("NFC"),
        rootName: BRIDGE_RAW_STORAGE_ROOT,
        workerPath,
      },
    };
  } catch (error) {
    if (signal.aborted) throw new Error("워커에서 드롭한 폴더 확인이 지연됐습니다. 다시 놓거나 폴더 선택을 사용해 주세요.");
    if (error instanceof RawMatchRootMissingError) return { mode: "raw-search-drop", selection: null };
    throw error;
  }
}

export async function listBridgeRawSearchFolders(requestedPath: string) {
  const relative = normalizeRemoteNasRelativePath(requestedPath);
  const roots = await photoStorageRoots();
  const entry = (actual: string, virtual: string, label: string) => ({
    name: path.basename(actual), type: "folder", path: virtual, displayPath: label, workerPath: actual,
  });
  if (!relative) {
    return {
      ok: true, root: BRIDGE_RAW_STORAGE_ROOT, path: "", displayPath: "사진 저장소",
      entries: roots.map((root) => entry(root, storageId(root), path.basename(root))),
    };
  }
  const [id, ...parts] = relative.split("/");
  const root = roots.find((directory) => storageId(directory) === id);
  if (!root) throw new Error("선택한 저장소가 워커에 연결되어 있지 않습니다.");
  const canonical = await resolveDirectory(path.join(root, ...parts), [root]);
  const displayPath = [path.basename(root), ...parts].join("/");
  const entries = (await readdir(canonical, { withFileTypes: true }))
    .filter((item) => item.isDirectory() && !isHiddenSystemFile(item.name))
    .map((item) => entry(path.join(canonical, item.name), relative + "/" + item.name, displayPath + "/" + item.name));
  return { ok: true, root: BRIDGE_RAW_STORAGE_ROOT, path: relative, displayPath, workerPath: canonical, entries };
}
