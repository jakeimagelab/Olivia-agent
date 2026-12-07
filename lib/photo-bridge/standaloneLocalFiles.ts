import { normalizeBridgeSelectionPath } from "@/lib/photo-bridge/sharedSelection";

export async function resolveBridgeLocalJpgs(root: FileSystemDirectoryHandle, paths: readonly string[]) {
  const directories = new Map<string, Promise<FileSystemDirectoryHandle>>([["", Promise.resolve(root)]]);
  const sources = [];
  for (const savedPath of paths) {
    const path = normalizeBridgeSelectionPath(savedPath);
    const parts = path.split("/");
    const name = parts.pop()!;
    if (!/\.jpe?g$/iu.test(name)) throw new Error("저장된 셀렉에 JPG가 아닌 파일이 있습니다.");
    let prefix = "";
    let parent = directories.get("")!;
    for (const segment of parts) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      const known = directories.get(prefix);
      parent = known ?? parent.then((directory) => directory.getDirectoryHandle(segment));
      directories.set(prefix, parent);
    }
    try {
      const directory = await parent;
      const handle = await directory.getFileHandle(name);
      sources.push({ name: handle.name, path, parent: directory, handle });
    } catch (cause) {
      throw new Error(`${path} 원본을 확인할 수 없습니다. Bridge에서 현재 셀렉을 다시 저장해 주세요.`, { cause });
    }
  }
  return sources;
}
