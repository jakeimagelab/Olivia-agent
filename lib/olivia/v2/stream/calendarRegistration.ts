import type { BridgeChatChoice } from "@/lib/photo-bridge/chatPhotoTask";
import { hasClientRegistrationIntent, NEGATIVE_MUTATION_PATTERN } from "../mutationIntentGuard";

export type CalendarAppointment = { date: string; time: string; title: string; location: string | null };
/** explicit: 모든 줄에 "등록·잡아줘" 같은 끝말이 있다. 없으면 다른 질문에 대한 답일 수도 있다. */
export type CalendarRequest = { explicit: boolean } & (
  | { kind: "register"; appointments: CalendarAppointment[] }
  /** 오전/오후를 말하지 않은 시간. 추측하지 않고 버튼 두 개로만 묻는다. */
  | { kind: "ask"; question: string; choices: BridgeChatChoice[] });

const WEEKDAYS = "월화수목금토일";
const DATE_PREFIX = /^(?:(오늘|내일|모레)|(20\d{2}-\d{2}-\d{2})|(?:(이번|다음)\s*주\s*)?([월화수목금토일])요일|(\d{1,2})\/(\d{1,2})|(?:(20\d{2})\s*년\s*)?(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일)(?:에)?\s+/u;
const TIME_PREFIX = /^(?:(오전|오후)\s*)?(\d{1,2})(?:\s*시(?:\s*(?:(\d{1,2})\s*분|(반)))?|:(\d{2}))(?:에)?\s+/u;
const REGISTER_SUFFIX = /\s+(?:(?:일정|달력|캘린더)(?:을|에|으로|로)?\s+)?(?:(?:등록|추가)(?:\s*해\s*(?:주세요|줘)?)?|예약\s*해\s*(?:주세요|줘)?|(?:잡아|넣어)\s*(?:주세요|줘))[.!]*$/u;
const NEXT_WEEKDAY = /다음\s*주\s*[월화수목금토일]요일/gu;
const EXTRA_INSTRUCTION = /[?？]|(?:알림|알람|장소|메모)\s*(?:은|는|도|:)|(?:매주|매일|매달|매월|격주|반복|말고|대신|아니고|아니면|가능하면)|다음\s*(?:주|달)|(?:변경|수정|이동|등록|추가|저장|보내|예약)\s*(?:하고|한\s*뒤|한\s*후)|(?:잡|넣)고\s|(?:보내|작성|만들어|바꿔|옮겨|수정|미뤄|당겨)\s*(?:줘|주세요|해)/u;
const UNCLEAR_TITLE = /\d\s*월|\d\s*일|\d\s*시|\d:\d|부터|까지|또는|에서(?:는|도|만)|해\s*줘|해\s*주세요/u;

// 끝말이 없는 문장은 "날짜 시간 제목"일 때만 일정이다. 묻는 말, 지난 일, 문장으로 끝나는 말은 일정이 아니다.
const NOT_A_BARE_TITLE = /뭐|뭘|무슨|언제|어디|누구|누가|어때|어떻|얼마|몇|있어|있나|있는|있지|없|비었|비어|비는|가능|알려|보여|찾아|검색|조회|브리핑|일정|스케줄|알림|알람|완료|끝|연기|미뤄|미루|당겨|변경|수정|이동|바꾸|바꿔|옮기|옮겨/u;
const SENTENCE_ENDING = /(?:[어야까네요다해죠냐]|[줘봐]|만나|[했됐었있없하되맞]지|[하가보나되]자|[했하있없되됐이]니|함|(?<!모)임|정리|분류|매칭|리사이즈|보정|셀렉|[가-힣](?:는|를|에|로|랑|하고|때))[.!~]*$/u;

const PLACE_PART = /^(?:서울|경기|인천|부산|대구|대전|광주|울산|세종|제주|강원|충북|충남|전북|전남|경북|경남|강남|강북|서초|송파|판교|분당|잠실|홍대)$|(?:시|군|구|동|읍|면|역|점|로|길|층|호)$/u;
const WITH_SOMEONE = /[가-힣](?:과|와|랑)$/u;
const ACTIVITY = /(?:답사|미팅|회의|촬영|확인|상담|방문|섭외|점검|논의|협의|헌팅|예약|선정|이동|투어|정리|리허설|계약)$/u;

const pad = (value: number) => String(value).padStart(2, "0");

function addDays(iso: string, days: number) {
  const value = new Date(`${iso}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function appointmentDate(prefix: RegExpExecArray, today: string, previous?: string) {
  const [, relative, iso, week, weekday, slashMonth, slashDay, year, koreanMonth, koreanDay] = prefix;
  if (relative) return addDays(today, relative === "내일" ? 1 : relative === "모레" ? 2 : 0);
  if (weekday) {
    // 한 주는 월요일에 시작한다.
    const offset = WEEKDAYS.indexOf(weekday) - (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (week === "다음") return addDays(today, offset + 7);
    if (week === "이번") return offset < 0 ? undefined : addDays(today, offset);
    // 오늘이 바로 그 요일이면 오늘인지 다음 주인지 알 수 없다.
    return offset === 0 ? undefined : addDays(today, (offset + 7) % 7);
  }
  const month = slashMonth ?? koreanMonth;
  const day = slashDay ?? koreanDay;
  if (year && !month) return;
  const date = iso ?? (month ? `${year ?? today.slice(0, 4)}-${pad(Number(month))}` : (previous ?? today).slice(0, 7)) + `-${pad(Number(day))}`;
  const value = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== date) return;
  // 해나 달을 말하지 않았는데 이미 지난 날짜면 언제를 뜻하는지 알 수 없다.
  return !iso && !year && date < today ? undefined : date;
}

function clockTime(half: string, hour: number, minute: number) {
  return `${pad(hour % 12 + (half === "오후" ? 12 : 0))}:${pad(minute)}`;
}

function appointmentTime(rest: string) {
  const match = TIME_PREFIX.exec(rest);
  if (!match) return;
  const [, half, hourText, minuteText, halfPast, clockMinute] = match;
  const hour = Number(hourText);
  const minute = halfPast ? 30 : Number(minuteText ?? clockMinute ?? 0);
  if (minute > 59 || hour > 23 || half && (hour < 1 || hour > 12)) return;
  // 오전/오후 없이 1~12시는 둘 다 될 수 있다.
  const clear = half ? clockTime(half, hour, minute) : hour >= 1 && hour <= 12 ? undefined : `${pad(hour)}:${pad(minute)}`;
  return { length: match[0].length, hour, minute, time: clear };
}

/** 장소를 말한 방식이 분명할 때만 나눈다. 어디까지가 장소인지 모르면 undefined. */
function splitLocation(text: string): { title: string; location: string | null } | undefined {
  const words = text.replace(/(^|\s)@\s+/gu, "$1@").split(/\s+/u);
  const fromAt = words.flatMap((word, index) => word.length > 2 && word.endsWith("에서") ? [index] : []);
  const signs = words.flatMap((word, index) => word.length > 1 && word.startsWith("@") ? [index] : []);
  const labels = words.flatMap((word, index) => word === "장소" ? [index] : []);
  if (!fromAt.length && !signs.length && !labels.length) return { title: text, location: null };
  if (fromAt.length + signs.length + labels.length > 1) return;

  if (labels.length) {
    const location = words.slice(labels[0] + 1).join(" ");
    // "촬영 장소 답사"의 장소는 제목의 일부일 수 있다.
    return labels[0] === 0 || !location || ACTIVITY.test(location) ? undefined
      : { title: words.slice(0, labels[0]).join(" "), location };
  }
  const index = fromAt[0] ?? signs[0];
  const before = words.slice(0, index);
  let after = words.slice(index + 1);
  let location = fromAt.length ? words[index].slice(0, -2) : words[index].slice(1);
  if (signs.length && /^\d+(?:층|호)$/u.test(after[0] ?? "")) {
    location += ` ${after[0]}`;
    after = after.slice(1);
  }
  const neighbour = before.at(-1);
  if (fromAt.length) {
    if (/^\d+(?:층|호)$/u.test(location)) return;
    if (neighbour && (after.length ? !WITH_SOMEONE.test(neighbour) : PLACE_PART.test(neighbour))) return;
  } else if (before.length && after.length || after.length && PLACE_PART.test(location)) return;
  const title = [...before, ...after].join(" ");
  return title ? { title, location } : undefined;
}

function spokenTime(date: string, time: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return `${year}년 ${month}월 ${day}일 ${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}시${minute ? ` ${minute}분` : ""}`;
}

/** 올리비아가 방금 물은 말에 답하는 중인가. 그때는 끝말 없는 "28일 오후 3시 촬영"을 새 일정으로 보지 않는다. */
export function answersRecentQuestion(last: { role: string; content: string; metadata?: unknown; created_at?: unknown } | undefined, now = Date.now()) {
  if (last?.role !== "assistant" || !/[?？]\s*$/u.test(last.content)) return false;
  const asked = Date.parse(String(last.created_at));
  if (Number.isFinite(asked) && now - asked > 30 * 60_000) return false;
  return (last.metadata as { routeDecision?: unknown } | null | undefined)?.routeDecision !== "CALENDAR_DIRECT";
}

/** 날짜·시간·제목이 모두 분명한 일정만 AI 없이 처리한다. 하나라도 애매하면 undefined로 헤르메스에 넘긴다. */
export function parseCalendarRequest(message: string, today: string): CalendarRequest | undefined {
  if (NEGATIVE_MUTATION_PATTERN.test(message) || hasClientRegistrationIntent(message)
    || EXTRA_INSTRUCTION.test(message.replace(NEXT_WEEKDAY, ""))) return;
  const rows = message.split(/[,\r\n]+/u).map((line) => line.trim()).filter(Boolean);
  let explicit = true;
  const parsed: (Omit<CalendarAppointment, "time"> & { time?: string; hour: number; minute: number })[] = [];
  for (const row of rows) {
    const prefix = DATE_PREFIX.exec(row);
    if (!prefix) return;
    const date = appointmentDate(prefix, today, parsed.at(-1)?.date);
    const rest = row.slice(prefix[0].length);
    const clock = appointmentTime(rest);
    if (!date || !clock) return;
    // 제목이 비어 "등록"만 남은 경우도 끝말로 보이도록 앞 공백을 남긴다.
    const tail = ` ${rest.slice(clock.length)}`;
    const suffix = REGISTER_SUFFIX.exec(tail);
    const text = (suffix ? tail.slice(0, suffix.index).replace(/([가-힣]{2})(?:을|를|으로)$/u, "$1") : tail).trim();
    if (!text || UNCLEAR_TITLE.test(text)) return;
    const place = splitLocation(text);
    if (!place || !/[\p{L}\p{N}]/u.test(place.title) || suffix && /[가-힣]로$/u.test(place.title)) return;
    if (!suffix && (NOT_A_BARE_TITLE.test(place.title) || SENTENCE_ENDING.test(place.title))) return;
    explicit &&= Boolean(suffix);
    parsed.push({ date, time: clock.time, hour: clock.hour, minute: clock.minute, ...place });
  }
  if (!parsed.length) return;

  const unclear = parsed.find(({ time }) => !time);
  if (!unclear) {
    return { kind: "register", explicit, appointments: parsed.map(({ date, time, title, location }) => ({ date, time: time!, title, location })) };
  }
  // 버튼 하나가 날짜까지 담은 완전한 문장이라, 나중에 눌러도 같은 일정으로 등록된다.
  const choices = (["오전", "오후"] as const).map((half) => ({
    label: `${half} ${unclear.hour}시${unclear.minute ? ` ${unclear.minute}분` : ""}`,
    value: parsed.map((row) => {
      const time = row === unclear ? clockTime(half, row.hour, row.minute) : row.time;
      const ending = `${row.title}${row.location ? ` 장소 ${row.location}` : ""} 등록`;
      return time ? `${spokenTime(row.date, time)} ${ending}` : `${row.date} ${row.hour}:${pad(row.minute)} ${ending}`;
    }).join("\n"),
  }));
  if (choices.some(({ value }) => !parseCalendarRequest(value, today))) return;
  const [, month, day] = unclear.date.split("-").map(Number);
  return { kind: "ask", explicit, question: `${month}월 ${day}일 "${unclear.title}", ${choices[0].label}인가요, ${choices[1].label}인가요?`, choices };
}
