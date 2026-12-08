/** SSD1/SSD2 프로젝트 폴더 안의 고정 하위 폴더 이름. 한 곳에서만 선언한다. */
export const JPG_INTEGRATED_DIRECTORY = "JPG전체";
export const JPG_RETOUCHED_DIRECTORY = "JPG_보정완료";
export const SELECTED_RAW_DIRECTORY = "Selected_RAW";
export const FINISHED_RAW_DIRECTORY = "Finished_RAW";
export const SCENE_CLASSIFIED_DIRECTORY = "씬별분류";

const JPG_GROUP_SUFFIX = "_JPG";

export function jpgSourceGroupName(sourceFolders: readonly string[]): string {
  const folderNames = sourceFolders.slice(-2);
  const prefix = folderNames.join("_").normalize("NFC").replace(/[\\/:*?"<>|\p{Cc}]/gu, "_");
  return prefix + JPG_GROUP_SUFFIX;
}

export function isJpgSourceGroupName(name: string): boolean {
  return name.length > JPG_GROUP_SUFFIX.length && name.toUpperCase().endsWith(JPG_GROUP_SUFFIX);
}
