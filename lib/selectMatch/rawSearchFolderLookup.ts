import { bridgeNasPhotoKind, isBridgeNasVisibleName } from "@/lib/photo-bridge/nasFolderLink";
import { normalizeRemoteNasRelativePath, validateRemoteNasEntryName } from "@/lib/remote-nas/path";

export const RAW_FOLDER_SAMPLE_BYTES = 64 * 1024;
export const RAW_FOLDER_SAMPLE_LIMIT = 2;

export type RawSearchFolderSample = {
  relativePath: string;
  size: number;
  headerSha256: string;
};

export type RawSearchFolderLookup = { folderName: string; samples: RawSearchFolderSample[] };

export function isRawSearchSourceName(name: string) {
  return isBridgeNasVisibleName(name) && !name.toLowerCase().startsWith("selected_raw");
}

export function normalizeRawSearchFolderLookup(input: unknown): RawSearchFolderLookup {
  if (!input || typeof input !== "object") throw new Error("드롭한 RAW 폴더 정보가 올바르지 않습니다.");
  const { folderName, samples } = input as Partial<RawSearchFolderLookup>;
  if (typeof folderName !== "string" || folderName.length > 255 || !isRawSearchSourceName(folderName)) {
    throw new Error("RAW 원본이 있는 폴더를 놓아 주세요.");
  }
  validateRemoteNasEntryName(folderName);
  if (!Array.isArray(samples) || !samples.length || samples.length > RAW_FOLDER_SAMPLE_LIMIT) {
    throw new Error("드롭한 폴더에서 확인할 RAW 파일이 없습니다.");
  }
  return {
    folderName,
    samples: samples.map((sample) => {
      if (!sample || typeof sample.relativePath !== "string" || sample.relativePath.length > 2_048
        || !Number.isSafeInteger(sample.size) || sample.size <= 0
        || typeof sample.headerSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(sample.headerSha256)) {
        throw new Error("RAW 폴더 확인에 사용할 파일 정보가 올바르지 않습니다.");
      }
      const relativePath = normalizeRemoteNasRelativePath(sample.relativePath);
      const parts = relativePath.split("/");
      if (!parts.every(isRawSearchSourceName) || bridgeNasPhotoKind(parts.at(-1) ?? "") !== "raw") {
        throw new Error("RAW 원본 파일의 상대경로가 필요합니다.");
      }
      return { relativePath, size: sample.size, headerSha256: sample.headerSha256 };
    }),
  };
}
