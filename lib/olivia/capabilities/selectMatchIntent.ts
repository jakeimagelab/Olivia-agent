import { resolveFeatureIntent } from "@/lib/olivia/features/resolver";

const SELECT_MATCH_HREFS = new Set(["/select-match", "/photo-sorting?mode=raw-match"]);
const SELECT_THEN_RAW_PATTERN = /(사진\s*셀렉|직접\s*셀렉|고객\s*셀렉).*(RAW\s*매칭|원본\s*매칭)|(RAW\s*매칭|원본\s*매칭).*(사진\s*셀렉|직접\s*셀렉|고객\s*셀렉)/i;
// "페이지"/"화면"을 명시하면 OPEN 의도이므로 이 결정론적 RUN 경로를 건너뛰고 기존
// resolveNavigationCapability(화면 이동) 쪽으로 넘긴다.
const OPEN_QUALIFIER = /(페이지|화면)/;

// "셀렉매칭"/"매칭"처럼 /select-match의 등록된 별칭(lib/toolNav.ts)과 정확히 같은 문장을
// 그대로 입력하면, resolveNavigationCapability가 confidence===1(완전 일치)로 판단해 GPT를
// 거치지 않고 곧바로 페이지 이동을 확정해버린다 — 사용자가 "채팅에서 바로 실행"하려는 의도
// (RUN)였어도 검증 없이 OPEN으로 새는 구조적 허점이다(2026-08-29 사용자 리포트). 그 경로에
// 도달하기 전에 먼저 이 함수로 select-match RUN 의도인지 확인한다.
export function isSelectMatchRunIntent(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || OPEN_QUALIFIER.test(trimmed)) return false;
  // This is a clear two-stage request (JPG selection first, RAW matching
  // second), not a request to merge the two workspace screens.  The existing
  // chat task keeps that sequence and asks for the actual JPG choice first.
  if (SELECT_THEN_RAW_PATTERN.test(trimmed)) return true;
  const resolution = resolveFeatureIntent(trimmed);
  // ambiguous(다른 "셀렉" 계열 기능과 겹침)면 여기서 단정하지 않고 기존 경로(GPT/후보 제시)로
  // 넘긴다 — select-match로 확실히 좁혀진 경우만 결정론적으로 가로챈다.
  return resolution.kind === "match" && SELECT_MATCH_HREFS.has(resolution.tool.href);
}

export function isBridgeRawMatchIntent(message: string): boolean {
  return /^(?:(?:고른\s*(?:거|사진)|선택한\s*사진)(?:을|를)?\s*)?(?:raw|로우|원본)\s*매칭(?:\s*(?:해\s*줘|해\s*주세요|해|하자))?[.!]*$/iu.test(message.trim());
}
