import { isHiddenSystemFile, SELECTABLE_IMAGE_EXTENSIONS } from "@/lib/photo/extensions";
import { isDeliveredRoundFolder, isInsideDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import { normalizePhotoToolFileKey, normalizePhotoToolSelectionKey } from "@/lib/photo-bridge/toolLinkage";

export { SELECTABLE_IMAGE_EXTENSIONS as SELECT_MATCH_JPG_EXTENSIONS };

export interface SelectMatchPhoto {
  name: string;
  basename: string;
  handle: FileSystemFileHandle;
  relativePath: string;
  thumbUrl: string | null;
  rating: number | null;
}

export interface SelectMatchFolderGroup {
  name: string;
  relativeDirectory: string;
  dirHandle: FileSystemDirectoryHandle;
  photos: SelectMatchPhoto[];
}

/** 폴더 이름 규칙 없이 JPG 계열 파일을 재귀 수집한다. */
export async function collectJpgFolderGroups(
  root: FileSystemDirectoryHandle,
  maxDepth = 5,
): Promise<SelectMatchFolderGroup[]> {
  const groups: SelectMatchFolderGroup[] = [];

  const scan = async (dir: FileSystemDirectoryHandle, depth = 0, relativeDirectory = "") => {
    if (depth > maxDepth) return;

    const photos: SelectMatchPhoto[] = [];
    const childDirectories: FileSystemDirectoryHandle[] = [];

    for await (const [name, handle] of (dir as any).entries()) {
      if (isHiddenSystemFile(name)) continue;
      if ((handle as FileSystemHandle).kind === "directory") {
        if (isDeliveredRoundFolder(name)) continue;
        childDirectories.push(handle as FileSystemDirectoryHandle);
        continue;
      }

      const ext = name.split(".").pop()?.toLowerCase() ?? "";
      if (!SELECTABLE_IMAGE_EXTENSIONS.has(ext)) continue;
      photos.push({
        name,
        basename: name.replace(/\.[^.]+$/, ""),
        handle: handle as FileSystemFileHandle,
        relativePath: relativeDirectory ? `${relativeDirectory}/${name}` : name,
        thumbUrl: null,
        rating: null,
      });
    }

    photos.sort((a, b) => a.name.localeCompare(b.name));
    const eligiblePhotos = photos.filter((photo) => !isInsideDeliveredRoundFolder(photo.relativePath));
    if (eligiblePhotos.length > 0) groups.push({ name: dir.name, relativeDirectory, dirHandle: dir, photos: eligiblePhotos });

    childDirectories.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of childDirectories) {
      await scan(child, depth + 1, relativeDirectory ? `${relativeDirectory}/${child.name}` : child.name);
    }
  };

  await scan(root);
  groups.sort((a, b) => a.name.localeCompare(b.name));
  return groups;
}

/** SelectMatchFolderGroup[]을 basename Set으로 평탄화한다 — nameParsing.ts의
 * parseNamesFromText/parseNamesFromFiles와 동일하게 소문자로 정규화해야 buildRawIndex/
 * computePreflight의 매칭 키(둘 다 .toLowerCase() 사용)와 대소문자가 어긋나지 않는다.
 * collectJpgFolderGroups()의 basename 자체는 소문자화되어 있지 않으므로(원본 파일명 그대로)
 * 여기서 명시적으로 낮춘다. */
export function flattenFolderGroupsToNames(groups: SelectMatchFolderGroup[]): Set<string> {
  const names = new Set<string>();
  for (const group of groups) {
    for (const photo of group.photos) names.add(photo.basename.toLowerCase());
  }
  return names;
}

/** Confirmed Bridge paths identify which subtrees are worth visiting. Basename-only selections
 * also look through scene folders. No file contents or ratings are read. */
export async function collectConfirmedJpgs(
  root: FileSystemDirectoryHandle,
  targets: ReadonlySet<string>,
  onProgress: (found: number) => void,
  maxDepth = 5,
): Promise<SelectMatchFolderGroup[]> {
  const missing = new Set(targets);
  const pathPrefixes = new Set<string>();
  let basenameTargets = 0;
  for (const target of targets) {
    const segments = target.split("/");
    if (segments.length === 1) basenameTargets += 1;
    for (let index = 1; index < segments.length; index += 1) {
      pathPrefixes.add(segments.slice(0, index).join("/"));
    }
  }

  const groups: SelectMatchFolderGroup[] = [];
  const queue = [{ dir: root, relativeDirectory: "", depth: 0 }];
  for (let index = 0; index < queue.length && missing.size; index += 1) {
    const { dir, relativeDirectory, depth } = queue[index];
    const photos: SelectMatchPhoto[] = [];
    const entries = (dir as FileSystemDirectoryHandle & {
      entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
    }).entries();
    for await (const [name, handle] of entries) {
      if (isHiddenSystemFile(name)) continue;
      const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name;
      if (handle.kind === "directory") {
        if (depth < maxDepth && !isDeliveredRoundFolder(name)) {
          const directoryKey = relativePath.split("/").map((part) => part.trim()).join("/").normalize("NFC").toLocaleLowerCase("en-US");
          if (basenameTargets || pathPrefixes.has(directoryKey)) {
            queue.push({ dir: handle as FileSystemDirectoryHandle, relativeDirectory: relativePath, depth: depth + 1 });
          }
        }
        continue;
      }

      const ext = name.split(".").pop()?.toLowerCase() ?? "";
      if (!SELECTABLE_IMAGE_EXTENSIONS.has(ext)) continue;
      const basename = name.replace(/\.[^.]+$/, "");
      const baseKey = normalizePhotoToolFileKey(name);
      const pathKey = normalizePhotoToolSelectionKey(relativePath);
      const foundBasename = missing.delete(baseKey);
      const foundPath = missing.delete(pathKey);
      if (!foundBasename && !foundPath) continue;
      if (foundBasename) basenameTargets -= 1;
      photos.push({ name, basename, handle: handle as FileSystemFileHandle, relativePath, thumbUrl: null, rating: null });
      onProgress(targets.size - missing.size);
      if (!missing.size) break;
    }
    if (photos.length) groups.push({ dirHandle: dir, name: dir.name, relativeDirectory, photos });
  }
  return groups;
}
