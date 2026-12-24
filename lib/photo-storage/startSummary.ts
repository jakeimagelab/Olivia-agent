export type PhotoStartKind = "jpg-prep" | "classification";

const JPG_ACTIVE = new Set(["MERGING"]);
const CLASSIFY_ACTIVE = new Set(["CLASSIFY_QUEUED", "CLASSIFYING", "CLASSIFY_VERIFYING"]);

/**
 * 시작 요청 뒤에 실제로 저장된 상태만 보고 말한다.
 * 이미 돌고 있거나 끝난 작업을 "시작했어요"라고 하지 않는다.
 */
export function photoStartSummary(kind: PhotoStartKind, project: { id: string; status: string }): { started: boolean; finished: boolean; text: string } {
  const { id, status } = project;
  const label = kind === "jpg-prep" ? "JPG 정리" : "사진 분류";
  const reference = `(작업 id ${id})`;
  const finished = kind === "jpg-prep" ? /^(?:MERGE_COMPLETED|COPY_|CLASSIFY_)/u.test(status) : status === "CLASSIFY_COMPLETED";
  if (finished) return { started: false, finished, text: `${label}는 이미 끝나 있어요. ${reference}` };
  if ((kind === "jpg-prep" ? JPG_ACTIVE : CLASSIFY_ACTIVE).has(status)) return { started: false, finished, text: `${label}가 이미 진행 중이에요. ${reference}` };
  return { started: true, finished, text: `${label}를 시작했어요. ${reference}` };
}
