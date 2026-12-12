import { hasClientRegistrationIntent, NEGATIVE_MUTATION_PATTERN } from "../mutationIntentGuard";

type CalendarAppointment = { date: string; time: string; title: string; location: null };

const DATE_PREFIX = /^(?:(오늘|내일|모레)|(20\d{2}-\d{2}-\d{2})|(?:(20\d{2})\s*년\s*)?(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일)\s+/u;
const KOREAN_TIME = /^(오전|오후)\s*(\d{1,2})(?:\s*시(?:\s*(\d{1,2})\s*분)?|:(\d{2}))\s+/u;
const CLOCK_TIME = /^(\d{1,2}):(\d{2})\s+/u;
const REGISTER_SUFFIX = /\s+(?:일정(?:을)?\s+)?(?:(?:등록|추가)(?:\s*해\s*(?:주세요|줘)?)?|잡아\s*(?:주세요|줘))[.!]*$/u;
const EXTRA_INSTRUCTION = /[?？]|(?:알림|알람|장소|메모)\s*(?:은|는|도|:)|(?:매주|매일|매달|반복|말고|대신|아니고|아니면|가능하면)|다음\s*(?:주|달)|(?:변경|수정|이동|등록|추가|저장|보내)\s*(?:하고|한\s*뒤|한\s*후)|(?:보내|작성|만들어|바꿔|옮겨|수정)\s*(?:줘|주세요|해)/u;
const pad = (value: number) => String(value).padStart(2, "0");

function appointmentDate(prefix: RegExpExecArray, today: string, previous?: string) {
  const [, relative, iso, year, month, day] = prefix;
  let date: string;
  if (relative) {
    const value = new Date(`${today}T00:00:00Z`);
    const offset = relative === "내일" ? 1 : relative === "모레" ? 2 : 0;
    value.setUTCDate(value.getUTCDate() + offset);
    return value.toISOString().slice(0, 10);
  }
  if (iso) date = iso;
  else if (month) date = `${year ?? today.slice(0, 4)}-${pad(Number(month))}-${pad(Number(day))}`;
  else if (!year && previous) date = `${previous.slice(0, 7)}-${pad(Number(day))}`;
  else return;

  const value = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date ? date : undefined;
}

function appointmentTime(rest: string) {
  const korean = KOREAN_TIME.exec(rest);
  const clock = korean ?? CLOCK_TIME.exec(rest);
  if (!clock) return;
  let hour = Number(korean ? korean[2] : clock[1]);
  const minute = Number(korean ? korean[3] ?? korean[4] ?? 0 : clock[2]);
  if (korean) {
    if (hour < 1 || hour > 12) return;
    hour = hour % 12 + (korean[1] === "오후" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return;
  return { time: `${pad(hour)}:${pad(minute)}`, length: clock[0].length };
}

/** Only a complete list of explicit appointment instructions can bypass interpretation. */
export function parseDirectCalendarRegistration(message: string, today: string): CalendarAppointment[] | undefined {
  if (NEGATIVE_MUTATION_PATTERN.test(message) || hasClientRegistrationIntent(message) || EXTRA_INSTRUCTION.test(message)) return;
  const rows = message.split(/[,\r\n]+/u).map((line) => line.trim()).filter(Boolean);
  const appointments: CalendarAppointment[] = [];
  for (const row of rows) {
    const prefix = DATE_PREFIX.exec(row);
    if (!prefix) return;
    const date = appointmentDate(prefix, today, appointments.at(-1)?.date);
    const rest = row.slice(prefix[0].length);
    const clock = appointmentTime(rest);
    if (!date || !clock) return;
    const tail = rest.slice(clock.length);
    const suffix = REGISTER_SUFFIX.exec(tail);
    if (!suffix) return;
    const title = tail.slice(0, suffix.index).trim();
    if (!title || !/[\p{L}\p{N}]/u.test(title) || /(?:\d\s*월|\d\s*일|\d\s*시|\d:\d|부터|까지|또는|에서\s|해\s*줘|해\s*주세요)/u.test(title)) return;
    appointments.push({ date, time: clock.time, title, location: null });
  }
  return appointments.length ? appointments : undefined;
}
