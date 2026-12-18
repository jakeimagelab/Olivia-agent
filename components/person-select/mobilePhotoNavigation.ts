import type { PersonSelectFolderManifest } from "@/lib/person-select/imagePaging";

export function mobilePhotoTotal(
  loaded: number, total: number, folders: { current?: string; manifest: PersonSelectFolderManifest } | null,
) {
  // A parent row includes descendants, but opening it shows only its own files.
  if (folders?.current === undefined) return Math.max(loaded, folders?.manifest.totalCount ?? total);
  const count = folders.current === "" ? folders.manifest.rootPhotoCount
    : folders.manifest.folders.find((entry) => entry.path === folders.current)?.directCount;
  return Math.max(loaded, count ?? 0);
}

export function mobilePhotoStep(dx: number, dy: number) {
  if (Math.abs(dx) < 44 || Math.abs(dx) < 1.5 * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}
