import { normalizeNfc } from "./folderRules";
import {
  isOriginalPhotoFile,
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
  const directories = [{ directory: root, prefix: "" }];
  const files: { handle: FileSystemFileHandle; path: string }[] = [];
  // Bound both directory enumeration and file snapshots, even for deep NAS trees.
  async function visit({ directory, prefix }: typeof directories[number]) {
    for await (const [name, handle] of (directory as DirectoryWithEntries).entries()) {
      const path = normalizeNfc(prefix ? `${prefix}/${name}` : name);
      if (handle.kind === "directory") {
        if (!prefix) topLevelFolders.push(path);
        if (!isOriginalFolder(path)) continue;
        folders.push(path);
        directories.push({ directory: handle as FileSystemDirectoryHandle, prefix: path });
      } else if (isOriginalPhotoFile(name)) {
        files.push({ handle: handle as FileSystemFileHandle, path });
      }
    }
  }
  let nextDirectory = 0;
  while (nextDirectory < directories.length) {
    const group = directories.slice(nextDirectory, nextDirectory + 4);
    nextDirectory += group.length;
    await Promise.all(group.map(visit));
  }
  let nextFile = 0;
  async function readFiles() {
    while (nextFile < files.length) {
      const index = nextFile++;
      const { handle, path } = files[index];
      sources[index] = { file: await handle.getFile(), relativePath: path };
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, files.length) }, readFiles));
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
      if (!isOriginalFolder(folder)) continue;
      folders.add(folder);
    }
    if (isOriginalPhotoFile(file.name)) sources.push({ file, relativePath: segments.join("/") });
  }
  if (!folderName) throw new Error("사진이 들어 있는 폴더 하나를 선택해 주세요.");
  return { folderName, scan: scanLocalPersonSelectFiles(sources, layout, [...topLevelFolders], [...folders]) };
}
