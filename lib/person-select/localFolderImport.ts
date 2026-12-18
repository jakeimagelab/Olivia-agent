import { normalizeNfc } from "./folderRules";
import {
  deriveLocalImportRecord,
  isPersonSelectJpegFile,
  isOriginalFolder,
  scanLocalPersonSelectFiles,
  type LocalPersonSelectSource,
  type PersonSelectImportLayout,
} from "./localImportRecords";

type DirectoryWithEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

export async function collectLocalPersonSelectFolder(root: FileSystemDirectoryHandle, layout: PersonSelectImportLayout) {
  const sources: LocalPersonSelectSource[] = [];
  const topLevelFolders: string[] = [];
  const folders: string[] = [];
  async function visit(directory: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, handle] of (directory as DirectoryWithEntries).entries()) {
      if (name.startsWith(".")) continue;
      const path = normalizeNfc(prefix ? `${prefix}/${name}` : name);
      if (handle.kind === "directory") {
        if (!prefix) topLevelFolders.push(path);
        if (!isOriginalFolder(layout, path)) continue;
        folders.push(path);
        await visit(handle as FileSystemDirectoryHandle, path);
      } else if (isPersonSelectJpegFile(name) && deriveLocalImportRecord(layout, path)) {
        sources.push({ file: await (handle as FileSystemFileHandle).getFile(), relativePath: path });
      }
    }
  }
  await visit(root, "");
  return { folderName: normalizeNfc(root.name), scan: scanLocalPersonSelectFiles(sources, layout, topLevelFolders, folders) };
}

export function collectLocalPersonSelectFileList(fileList: FileList, layout: PersonSelectImportLayout) {
  const sources: LocalPersonSelectSource[] = [];
  const topLevelFolders = new Set<string>();
  const folders = new Set<string>();
  let folderName = "";
  for (const file of Array.from(fileList)) {
    const [root, ...segments] = normalizeNfc(file.webkitRelativePath.replace(/\\/g, "/")).split("/");
    if (!root || segments.length === 0 || (folderName && root !== folderName)) throw new Error("사진이 들어 있는 폴더 하나를 선택해 주세요.");
    folderName = root;
    if (segments.length > 1) {
      topLevelFolders.add(segments[0]);
      const folder = segments.slice(0, -1).join("/");
      if (!isOriginalFolder(layout, folder)) continue;
      folders.add(folder);
    }
    if (isPersonSelectJpegFile(file.name)) sources.push({ file, relativePath: segments.join("/") });
  }
  if (!folderName) throw new Error("사진이 들어 있는 폴더 하나를 선택해 주세요.");
  return { folderName, scan: scanLocalPersonSelectFiles(sources, layout, [...topLevelFolders], [...folders]) };
}
