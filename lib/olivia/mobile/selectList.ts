type SelectEvent = {
  status: "draft" | "open" | "closed";
  deadline_at: string;
  people_count: number;
  submitted_count: number;
  delivery_mode?: string;
  access_mode?: string;
  shared_submitted_at?: string | null;
  raw_matched_at?: string | null;
};

const DAY_MS = 86_400_000;
const RECENT_MS = 14 * DAY_MS;

/** 마감까지 남은 날. 3일 이내이거나 지났으면 경고색으로 보여준다. */
export function deadlineBadge(deadline: string, now = Date.now()): { text: string; urgent: boolean } {
  const at = new Date(deadline).getTime();
  if (!Number.isFinite(at)) return { text: "마감일 없음", urgent: false };
  const day = (value: number) => Date.parse(`${new Date(value).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })}T00:00:00Z`);
  const days = Math.round((day(at) - day(now)) / DAY_MS);
  if (at < now) return { text: "마감 지남", urgent: true };
  return { text: days === 0 ? "오늘 마감" : `마감 ${days}일 전`, urgent: days <= 3 };
}

/** 모두 제출했거나 마감해서 받은 선택이 있으면 '선택 끝남'이다. 매칭까지 끝난 지 2주가 지나면 접어 둔다. */
export function selectListGroups<T extends SelectEvent>(events: T[], now = Date.now()) {
  const groups: { open: T[]; done: T[]; rest: T[] } = { open: [], done: [], rest: [] };
  for (const event of events) {
    const shared = event.access_mode === "project_shared";
    const submitted = shared ? Boolean(event.shared_submitted_at) : event.submitted_count > 0;
    const complete = shared ? submitted : event.people_count > 0 && event.submitted_count >= event.people_count;
    const old = event.raw_matched_at && now - new Date(event.raw_matched_at).getTime() > RECENT_MS;
    if (event.status === "draft" || old || (event.status === "closed" && (!submitted || event.delivery_mode === "gallery"))) groups.rest.push(event);
    else if (event.delivery_mode !== "gallery" && (complete || event.status === "closed")) groups.done.push(event);
    else groups.open.push(event);
  }
  groups.open.sort((left, right) => left.deadline_at.localeCompare(right.deadline_at));
  return groups;
}

/** 단체방에 올려도 되는 안내문. 개인 비밀번호는 넣지 않는다. */
export function unsubmittedNotice({ title, deadline, link, names }: { title: string; deadline: string; link: string; names: string[] }) {
  return [
    `안녕하세요, 포토클리닉입니다.\n‘${title}’ 사진 선택이 아직 끝나지 않았습니다.`,
    names.length ? `아직 고르지 않으신 분 · ${names.join(", ")}` : "",
    `선택 마감 · ${deadline}\n${link}`,
  ].filter(Boolean).join("\n\n");
}
