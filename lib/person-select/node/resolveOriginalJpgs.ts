import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";

import { CAMERA_JPG_EXTENSIONS, isHiddenSystemFile } from "@/lib/photo/extensions";

const systemNames = new Set(["@eadir", "#recycle", "@recycle", "$recycle.bin", "system volume information", "__macosx"]);
const isVisible = (name: string) => Boolean(name) && !isHiddenSystemFile(name)
  && !systemNames.has(name.toLowerCase()) && !/[\\\0]/u.test(name);
const isJpg = (name: string) => CAMERA_JPG_EXTENSIONS.has(path.extname(name).slice(1).toLowerCase());
const fingerprint = (name: string, size: number) => `${size}:${name}`;

type Original = { relativePath: string; size?: number | null };
type Candidate = { relativePath: string; size: number; identity: string };

/** Match upload paths first. A moved JPG needs a unique name and byte count in this tree. */
export async function resolveOriginalJpgs(root: string, files: readonly Original[]): Promise<(string | null)[]> {
  const requested = new Set<string>();
  const duplicates = new Set<string>();
  const names = new Set<string>();
  const keys = files.map(({ relativePath }) => {
    const key = relativePath.normalize("NFC");
    const parts = key.split("/");
    if (/^[a-z]:/iu.test(key) || !parts.every(isVisible) || !isJpg(key)) return null;
    if (requested.has(key)) duplicates.add(key);
    requested.add(key);
    names.add(parts.at(-1)!);
    return key;
  });
  const result = files.map((): string | null => null);
  if (!names.size || !root || !(await lstat(path.resolve(root))).isDirectory()) return result;

  const base = await realpath(root);
  const exact = new Map<string, Candidate>();
  const moved = new Map<string, Candidate | null>();
  const blocked = new Set<string>();
  const folders = [{ relative: "", ambiguous: false }];
  for (const { relative, ambiguous } of folders) {
    const directory = path.join(base, relative);
    if (await realpath(directory) !== directory) throw new Error("원본 폴더의 실제 경로가 변경되었습니다.");
    const entries = (await readdir(directory, { withFileTypes: true })).filter((entry) => isVisible(entry.name));
    const seen = new Set<string>();
    for (const entry of entries) {
      const key = path.posix.join(relative, entry.name).normalize("NFC");
      if (seen.has(key) || entry.isSymbolicLink()) blocked.add(key);
      seen.add(key);
    }

    const matches: { relativePath: string; key: string; name: string; unsafe: boolean }[] = [];
    for (const entry of entries) {
      const relativePath = path.posix.join(relative, entry.name);
      const key = relativePath.normalize("NFC");
      const unsafe = ambiguous || blocked.has(key);
      if (entry.isDirectory()) {
        folders.push({ relative: relativePath, ambiguous: unsafe });
      } else if (entry.isFile() && names.has(entry.name.normalize("NFC"))) {
        matches.push({ relativePath, key, name: entry.name.normalize("NFC"), unsafe });
      }
    }

    // Bound simultaneous NAS requests and never read the photo contents.
    for (let offset = 0; offset < matches.length; offset += 24) {
      await Promise.all(matches.slice(offset, offset + 24).map(async ({ relativePath, key, name, unsafe }) => {
        const info = await lstat(path.join(base, relativePath));
        if (!info.isFile()) throw new Error("원본 사진의 파일 형식이 변경되었습니다.");
        const candidate = { relativePath, size: info.size, identity: `${info.dev}:${info.ino}` };
        if (!unsafe) exact.set(key, candidate);
        const id = fingerprint(name, info.size);
        moved.set(id, unsafe || moved.has(id) ? null : candidate);
      }));
    }
  }

  // Reserve exact matches before assigning fallbacks, regardless of request order.
  const claimed = new Set<string>();
  const fallback = new Map<string, number>();
  keys.forEach((key, index) => {
    if (!key || duplicates.has(key)) return;
    const size = files[index].size;
    const original = exact.get(key);
    if (original && (size == null || original.size === size) && !claimed.has(original.identity)) {
      result[index] = original.relativePath;
      claimed.add(original.identity);
    }
  });
  keys.forEach((key, index) => {
    const size = files[index].size;
    if (!key || duplicates.has(key) || exact.has(key) || size == null || !Number.isSafeInteger(size) || size <= 0) return;
    for (let part = key; part !== "."; part = path.posix.dirname(part)) {
      if (blocked.has(part)) return;
    }
    const candidate = moved.get(fingerprint(path.posix.basename(key), size));
    if (!candidate || claimed.has(candidate.identity)) return;
    const previous = fallback.get(candidate.identity);
    if (previous !== undefined) result[previous] = null;
    else {
      fallback.set(candidate.identity, index);
      result[index] = candidate.relativePath;
    }
  });
  return result;
}
