type DirectoryDropItem = DataTransferItem & {
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
};

export function supportsPhotoFolderDrop() {
  return typeof DataTransferItem !== "undefined"
    && typeof (DataTransferItem.prototype as DirectoryDropItem).getAsFileSystemHandle === "function";
}

export async function readDroppedPhotoFolder(transfer: Pick<DataTransfer, "items">) {
  const items = (Array.from(transfer.items) as DirectoryDropItem[]).filter((item) => item.kind === "file");
  if (items.length !== 1) throw new Error("작업 폴더를 한 개만 놓아 주세요.");
  const [item] = items;
  if (!item.getAsFileSystemHandle) throw new Error("이 브라우저에서는 [폴더 선택]을 사용해 주세요.");
  // Capture the handle while the drop event still grants access.
  const handle = await item.getAsFileSystemHandle();
  if (handle?.kind !== "directory") throw new Error("사진 파일이 들어 있는 폴더를 놓아 주세요.");
  return handle as FileSystemDirectoryHandle;
}
