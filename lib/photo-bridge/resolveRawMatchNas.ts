import { findLocalFolderOnNas, findNasFolderByTrail } from "@/lib/photo-bridge/browserNasLink";
import { BRIDGE_NAS_MAPPING_LIMIT, resolveBridgeNasFindResult } from "@/lib/photo-bridge/nasFolderLink";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { bridgePhotoNasSource } from "@/lib/photo-bridge/standalonePhotoSources";
import { normalizeRemoteNasRelativePath, parentRemoteNasPath } from "@/lib/remote-nas/path";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

type Jpg = { relativePath: string; size: number };
export type RawNasMatch = { selection: RemoteNasSelection; wholeFolderVerified: boolean; photoPaths?: string[] };

function selectedJpgs(target: BridgePhotoToolTarget): Jpg[] {
  const row = target.row;
  if (!row?.selected_files.length || row.selected_files.length > BRIDGE_NAS_MAPPING_LIMIT) return [];
  const sizes = row.selection_state.selectedSizes ?? {};
  const files: Jpg[] = [];
  for (const relativePath of row.selected_files) {
    const size = sizes[relativePath];
    if (!Number.isSafeInteger(size) || size <= 0) return [];
    files.push({ relativePath, size });
  }
  return files;
}

function folderTrail(localPath: string, label?: string) {
  const parts = normalizeRemoteNasRelativePath(localPath).split("/");
  const literalNames = label?.split(" / ");
  // Keep the saved spelling when it refers to the same path. Mac/NAS can store NFD names.
  return literalNames?.join("/").normalize("NFC") === parts.join("/").normalize("NFC") ? literalNames : parts;
}

async function verifyNasSelection(basePath: string, childNames: string[], jpgs: Jpg[], signal: AbortSignal) {
  try {
    const mapped = await remoteWorkerNasDataSource.lookupBridgeFolder({
      mode: "map", basePath, childNames, photoPaths: jpgs.map(({ relativePath }) => relativePath),
    }, signal);
    const photoPaths = mapped.photoPaths.filter((path): path is string => path !== null);
    if (photoPaths.length !== jpgs.length) return;
    const locations = new Map<string, Jpg[]>();
    for (const [index, relativePath] of photoPaths.entries()) {
      if (relativePath.normalize("NFC") !== jpgs[index].relativePath.normalize("NFC")) return;
      const fullPath = mapped.selection.path + "/" + relativePath;
      const parent = parentRemoteNasPath(fullPath);
      const files = locations.get(parent) ?? [];
      files.push({ relativePath: fullPath, size: jpgs[index].size });
      locations.set(parent, files);
    }
    const folders = [...locations];
    const source = bridgePhotoNasSource(mapped.selection.path);
    for (let start = 0; start < folders.length; start += 4) {
      const checked = await Promise.all(folders.slice(start, start + 4).map(async ([parent, files]) => {
        const { entries } = await source.listFolder(parent, { signal });
        const sizes = new Map(entries.filter(({ kind }) => kind === "file").map(({ path, sizeBytes }) => [path, sizeBytes]));
        return files.every(({ relativePath, size }) => sizes.get(relativePath) === size);
      }));
      if (checked.includes(false)) return;
    }
    return { selection: mapped.selection, wholeFolderVerified: false, photoPaths };
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

export async function resolveRawMatchNas(
  target: BridgePhotoToolTarget, localPath: string, useSelection: boolean, signal: AbortSignal,
): Promise<RawNasMatch | undefined> {
  const dirs = folderTrail(localPath, target.row?.local_label);
  const jpgs = useSelection ? selectedJpgs(target) : [];
  const shootIndex = dirs.findIndex((name) => /^\d{4}(?:[_\s-]|$)/u.test(name));
  if (jpgs.length && shootIndex >= 0) {
    // Shot folders have a date/name in the primary photo root.
    const direct = await verifyNasSelection(dirs[shootIndex], dirs.slice(shootIndex + 1), jpgs, signal);
    if (direct) return direct;
  }

  const candidates = target.root ? await findLocalFolderOnNas(target.root, dirs, signal)
    : jpgs.length ? await findNasFolderByTrail(dirs, signal) : undefined;
  if (!candidates) return;
  const exact = resolveBridgeNasFindResult(candidates) === "linked" ? candidates.candidates[0].selection : undefined;
  if (exact) {
    if (!jpgs.length) return { selection: exact, wholeFolderVerified: true };
    const verified = await verifyNasSelection(exact.path, [], jpgs, signal);
    if (!verified) return;
    return { ...verified, wholeFolderVerified: true };
  }

  // The NAS can have additional photos or folders. Verify the requested JPGs there.
  if (!jpgs.length || !candidates.complete) return;
  let verified: RawNasMatch | undefined;
  for (const { selection } of candidates.candidates) {
    const match = await verifyNasSelection(selection.path, [], jpgs, signal);
    if (!match) continue;
    if (verified) return;
    verified = match;
  }
  return verified;
}
