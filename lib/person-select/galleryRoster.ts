import { createHmac, randomInt } from "node:crypto";
import * as XLSX from "xlsx";
import { derivePersonLoginName } from "./folderRules";
import type { PersonSelectGalleryPinMode } from "./gallery";

const MAX_ROSTER_ROWS = 1000;
const MAX_PHONE_LENGTH = 20;
const rosterHeaders = {
  name: ["이름", "성명", "name"],
  hospital: ["병원명", "병원", "hospital", "clinic"],
  phone: ["전화번호", "휴대전화", "연락처", "phone"],
} as const;

type RosterInput = { row: number; name: string; hospital: string; phone: string };
export type GalleryAttendee = { id: string; display_name: string; group_label: string | null; pin_code: string };

function normalizeCell(value: unknown) {
  return (typeof value === "string" || typeof value === "number" ? String(value) : "").normalize("NFC").trim();
}

export function parseGalleryRoster(bytes: Uint8Array, fileName: string): RosterInput[] {
  const extension = fileName.split(".").at(-1)?.toLowerCase();
  if (extension !== "csv" && extension !== "xlsx" && extension !== "xls") throw new Error("엑셀 또는 CSV 파일을 선택해 주세요.");
  if (extension !== "csv") {
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
    if ((extension === "xlsx" && !zip) || (extension === "xls" && !ole)) throw new Error("엑셀 파일 형식을 확인해 주세요.");
  }
  let spreadsheet: string | Uint8Array = bytes;
  if (extension === "csv") {
    try { spreadsheet = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { spreadsheet = new TextDecoder("euc-kr", { fatal: true }).decode(bytes); }
  }
  const workbook = XLSX.read(spreadsheet, {
    type: typeof spreadsheet === "string" ? "string" : "array",
    sheets: 0,
    dense: true,
    raw: true,
    sheetRows: MAX_ROSTER_ROWS + 2,
  });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("참석자 목록을 찾지 못했습니다.");
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true, defval: "" });
  const header = (rows.shift() ?? []).map((value) => normalizeCell(value).toLowerCase().replace(/\s+/gu, ""));
  const column = (names: readonly string[]) => header.findIndex((value) => names.includes(value));
  const nameIndex = column(rosterHeaders.name);
  const hospitalIndex = column(rosterHeaders.hospital);
  const phoneIndex = column(rosterHeaders.phone);
  if (nameIndex < 0) throw new Error("첫 줄에 이름 열을 넣어 주세요.");
  if (rows.length > MAX_ROSTER_ROWS) throw new Error("한 번에 참석자 1,000명까지 등록할 수 있습니다.");
  const output: RosterInput[] = [];
  for (const [index, row] of rows.entries()) {
    const name = normalizeCell(row[nameIndex]);
    const hospital = normalizeCell(row[hospitalIndex]);
    const phoneText = normalizeCell(row[phoneIndex]);
    if (!name && !hospital && !phoneText) continue;
    if (!name || name.length > 100 || hospital.length > 160 || /[\u0000-\u001f]/u.test(name + hospital)) {
      throw new Error(`${index + 2}행의 이름과 병원명을 확인해 주세요.`);
    }
    if (phoneText && (!/^[\d+()\s-]+$/u.test(phoneText) || phoneText.replace(/\D/gu, "").length > MAX_PHONE_LENGTH)) {
      throw new Error(`${index + 2}행의 전화번호를 확인해 주세요.`);
    }
    output.push({ row: index + 2, name, hospital, phone: phoneText.replace(/\D/gu, "") });
  }
  if (!output.length) throw new Error("등록할 참석자가 없습니다.");
  return output;
}

function attendeeId(secret: string, eventId: string, row: RosterInput) {
  const hash = createHmac("sha256", secret).update(JSON.stringify([eventId, row.name, row.hospital, row.phone])).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function planGalleryAttendees(input: {
  rows: readonly RosterInput[];
  eventId: string;
  secret: string;
  pinMode: PersonSelectGalleryPinMode;
  existing: readonly GalleryAttendee[];
}) {
  const people = new Map(input.existing.map((person) => [person.id, person]));
  const usedPins = new Set(input.existing.map((person) => person.pin_code));
  const requested = new Set<string>();
  const inserts: Array<GalleryAttendee & { event_id: string; login_name: string }> = [];
  for (const row of input.rows) {
    const id = attendeeId(input.secret, input.eventId, row);
    if (requested.has(id)) continue;
    requested.add(id);
    if (people.has(id)) continue;
    let pin = row.phone.slice(-4);
    if (input.pinMode === "phone") {
      if (pin.length < 4) throw new Error(`${row.row}행의 전화번호가 필요합니다.`);
      if (usedPins.has(pin)) throw new Error(`${row.row}행의 전화번호 뒷자리와 같은 PIN이 있습니다. 무작위 PIN으로 등록해 주세요.`);
    } else {
      if (usedPins.size >= 10_000) throw new Error("사용 가능한 4자리 PIN이 없습니다.");
      const start = randomInt(10_000);
      for (let offset = 0; offset < 10_000; offset += 1) {
        pin = String((start + offset) % 10_000).padStart(4, "0");
        if (!usedPins.has(pin)) break;
      }
    }
    usedPins.add(pin);
    inserts.push({
      id, event_id: input.eventId, display_name: row.name, login_name: derivePersonLoginName(row.name),
      group_label: row.hospital || null, pin_code: pin,
    });
  }
  return { inserts, registeredCount: requested.size, existingCount: requested.size - inserts.length };
}

function csvCell(value: string) {
  const safe = /^[\s]*[=+\-@]/u.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function galleryAttendeeCsv(people: readonly GalleryAttendee[]) {
  return "\uFEFF" + [
    ["이름", "병원명", "PIN"],
    ...people.map((person) => [person.display_name, person.group_label ?? "", person.pin_code]),
  ].map((row) => row.map(csvCell).join(",")).join("\r\n");
}
