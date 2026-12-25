import { NAS_DISCONNECTED_MESSAGE } from "@/lib/remote-jobs/nasRoot";

export type ProgressMark = { at: number; current: number };
const MIN_WATCH_MS = 15_000;

/** 지켜본 동안의 속도로 남은 시간을 어림한다. 아직 모르면 null. */
export function minutesLeft(marks: Record<string, ProgressMark>, id: string, current: number, total: number, now = Date.now()): number | null {
  const first = marks[id];
  // 새 단계가 시작되면 장수가 다시 0부터 오르므로 처음부터 잰다.
  if (!first || current < first.current) { marks[id] = { at: now, current }; return null; }
  const moved = current - first.current;
  if (now - first.at < MIN_WATCH_MS || moved <= 0 || current >= total) return null;
  return Math.max(1, Math.ceil((total - current) * (now - first.at) / moved / 60_000));
}

/** 실패 이유를 사람이 읽을 말로 바꾼다. 모르는 이유는 지어내지 않고 원문을 붙인다. */
export function photoFailureReason(error?: string | null): string {
  const text = error?.trim();
  if (!text) return "실패 이유가 기록되지 않았어요";
  if (text.includes(NAS_DISCONNECTED_MESSAGE.slice(0, 12))) return "NAS가 연결돼 있지 않아 사진 폴더를 열지 못했어요";
  if (/ENOENT|no such file/iu.test(text)) return "작업할 폴더나 파일을 찾지 못했어요. NAS 연결과 폴더 이름을 확인해 주세요";
  if (/EACCES|EPERM|permission denied/iu.test(text)) return "폴더를 열 권한이 없어요";
  if (/ENOSPC|no space/iu.test(text)) return "저장 공간이 부족해요";
  if (/ETIMEDOUT|timed? ?out/iu.test(text)) return "응답이 없어 작업이 멈췄어요";
  return /[가-힣]/u.test(text) ? text : `작업이 멈췄어요 (${text.slice(0, 120)})`;
}

/** 끊긴 것을 알면서 시작하면 나중에 실패로만 돌아온다. 누르자마자 이 이유를 보여준다. */
export const NAS_BLOCKED_TEXT = "NAS가 연결돼 있지 않아 지금은 사진 작업을 시작할 수 없어요. 맥스튜디오에서 BackUp(RAID)를 연결해 주세요.";
