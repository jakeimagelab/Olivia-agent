import * as XLSX from "xlsx";
import {
  CONTI_EXCEL_COLUMNS, CONTI_EXCEL_CREATOR,
  type ContiExcelChecklistItem,
  type ContiExcelColumnKey,
  type ContiExcelImport,
  type ContiExcelScene,
} from "@/lib/conti/excelColumns";
import type { ContiMedia } from "@/components/conti/v2/types";

const MAX_ROWS = 3000;
const MAX_COLUMNS = 256;
export const MAX_CONTI_EXCEL_BYTES = 4.4 * 1024 * 1024;

function normalizeHeader(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\s()[\]{}./·_-]+/g, "");
}

const HEADERS = new Map<string, ContiExcelColumnKey>(CONTI_EXCEL_COLUMNS.flatMap(({ key, label, aliases }) =>
  [label, ...aliases].map((header) => [normalizeHeader(header), key] as const),
));

type Sheet = {
  rows: string[][];
  merges: XLSX.Range[];
};

function readSheet(worksheet: XLSX.WorkSheet): Sheet {
  if (!worksheet["!ref"]) return { rows: [], merges: [] };
  const range = XLSX.utils.decode_range(worksheet["!fullref"] ?? worksheet["!ref"]);
  if (range.e.r >= MAX_ROWS || range.e.c >= MAX_COLUMNS) {
    throw new Error(`시트는 ${MAX_ROWS}행, ${MAX_COLUMNS}열 이내로 준비해 주세요.`);
  }
  const rows = Array.from({ length: range.e.r + 1 }, () => [] as string[]);
  for (const address of Object.keys(worksheet)) {
    if (address.startsWith("!")) continue;
    const { r, c } = XLSX.utils.decode_cell(address);
    if (!rows[r] || c > range.e.c) continue;
    const cell: XLSX.CellObject = worksheet[address];
    if (cell.t === "e") continue;
    rows[r][c] = typeof cell.v === "string" ? cell.v : cell.w ?? XLSX.utils.format_cell(cell);
  }
  const merges = worksheet["!merges"] ?? [];
  for (const { s, e } of merges) {
    for (let row = s.r; row <= Math.min(e.r, range.e.r); row++) {
      for (let column = s.c; column <= Math.min(e.c, range.e.c); column++) {
        if (row !== s.r || column !== s.c) delete rows[row]?.[column];
      }
    }
  }
  return { rows, merges };
}

function loadWorkbook(bytes: Uint8Array, filename: string): XLSX.WorkBook {
  if (/\.csv$/i.test(filename)) {
    let csv: string;
    try {
      csv = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      csv = new TextDecoder("euc-kr", { fatal: true }).decode(bytes);
    }
    return XLSX.read(csv, { type: "string", raw: true, sheetRows: MAX_ROWS + 1 });
  }
  return XLSX.read(bytes, { type: "array", sheetRows: MAX_ROWS + 1 });
}

function headerCells(row: string[]) {
  const columns = new Map<ContiExcelColumnKey, number>();
  row.forEach((value, column) => {
    const key = HEADERS.get(normalizeHeader(value));
    if (key && !columns.has(key)) columns.set(key, column);
  });
  return columns;
}

function findHeader(rows: string[][]) {
  let header: { row: number; columns: Map<ContiExcelColumnKey, number> } | undefined;
  rows.forEach((row, index) => {
    const columns = headerCells(row);
    if (columns.has("name") && (!header || columns.size > header.columns.size)) header = { row: index, columns };
  });
  if (!header) throw new Error("'장면' 열을 찾지 못했습니다.");
  return header;
}

function extraHeaders(row: string[], used: Set<number>) {
  const names = new Set<string>();
  const columns = new Map<number, string>();
  row.forEach((value, index) => {
    const label = value.trim();
    if (used.has(index) || !label) return;
    let uniqueLabel = label;
    for (let suffix = 2; names.has(uniqueLabel); suffix++) uniqueLabel = `${label} (${suffix})`;
    names.add(uniqueLabel);
    columns.set(index, uniqueLabel);
  });
  return columns;
}

function readMedia(value: string): ContiMedia {
  const normalized = value.normalize("NFKC").toLowerCase().replace(/\s/g, "");
  const hasPhoto = /사진|photo|스틸/.test(normalized);
  const hasVideo = /영상|video|동영상/.test(normalized);
  if (hasPhoto && hasVideo) return "photo_video";
  if (hasVideo) return "video";
  return hasPhoto ? "photo" : "none";
}

function parseMinutes(value: string): Pick<ContiExcelScene, "minutes" | "minutesWith"> {
  const sharedWith = value.trim().match(/^(.+?)\s*번과\s*함께$/u)?.[1];
  if (sharedWith) return { minutes: null, minutesWith: sharedWith };
  const number = value.normalize("NFKC").match(/\d[\d,]*/)?.[0];
  if (!number) return { minutes: null };
  const minutes = Number(number.replace(/,/g, ""));
  if (minutes > 2147483647) throw new Error("'분' 열에 저장할 수 없는 숫자가 있습니다.");
  return { minutes };
}

const TOTAL_ROW = /^(?:(?:총)?합계|소계|총계|total|subtotal)(?:\s|[(:：]|$)/iu;
const GUIDANCE_ROW = /^(?:[※*]|(?:안내(?:\s*문구|\s*사항)?|참고(?:\s*사항)?|유의\s*사항|작성\s*방법|촬영\s*안내)(?:\s|[:：]|$))/u;

function readScenes(sheet: Sheet): Pick<ContiExcelImport, "conti" | "extraColumns" | "hospitalName"> {
  const header = findHeader(sheet.rows);
  const extra = extraHeaders(sheet.rows[header.row], new Set(header.columns.values()));
  const { rows, merges } = sheet;
  // These attributes apply to each scene within the vertical merge. The minutes
  // column is handled separately because only its first scene owns the duration.
  for (const field of ["shoot_day", "group", "space_text"] as const) {
    const column = header.columns.get(field);
    if (column === undefined) continue;
    for (const { s, e } of merges) {
      if (s.c !== column || e.c !== column || s.r <= header.row || s.r === e.r) continue;
      const shared = rows[s.r]?.[column];
      if (!shared) continue;
      for (let index = s.r + 1; index <= Math.min(e.r, rows.length - 1); index++) rows[index][column] = shared;
    }
  }
  const value = (row: string[], key: ContiExcelColumnKey) => row[header.columns.get(key) ?? -1] ?? "";
  const conti: ContiExcelScene[] = [];
  const scenesByRow = new Map<number, ContiExcelScene>();
  for (let index = header.row + 1; index < sheet.rows.length; index++) {
    const row = sheet.rows[index];
    const name = value(row, "name").trim();
    const group = value(row, "group").trim();
    const code = value(row, "scene_code").trim();
    if (!name || TOTAL_ROW.test(name) || TOTAL_ROW.test(code) || TOTAL_ROW.test(group) || GUIDANCE_ROW.test(name)) continue;
    const scene: ContiExcelScene = {
      scene_code: code || `S${conti.length + 1}`,
      group,
      name,
      shoot_day: value(row, "shoot_day"),
      fixed_time_text: value(row, "fixed_time_text"),
      ...parseMinutes(value(row, "minutes")),
      media: readMedia(value(row, "media")),
      keyword: value(row, "keyword"),
      description: value(row, "description"),
      space_text: value(row, "space_text"),
      people_text: value(row, "people_text"),
      patient_role_text: value(row, "patient_role_text"),
      preparation_text: value(row, "preparation_text"),
      note: value(row, "note"),
      extra: Object.fromEntries([...extra].map(([column, label]) => [label, row[column] ?? ""])),
    };
    conti.push(scene);
    scenesByRow.set(index, scene);
  }
  const minutesColumn = header.columns.get("minutes");
  for (const { s, e } of sheet.merges) {
    if (s.c !== minutesColumn || s.r <= header.row || s.r === e.r) continue;
    const anchor = scenesByRow.get(s.r);
    if (anchor?.minutes == null) continue;
    for (let index = s.r + 1; index <= Math.min(e.r, sheet.rows.length - 1); index++) {
      const scene = scenesByRow.get(index);
      if (scene) scene.minutesWith = anchor.scene_code;
    }
  }
  if (!conti.length) throw new Error("가져올 콘티 장면이 없습니다.");
  const titles = rows.slice(0, header.row).flat().filter(Boolean);
  const hospitalName = titles.map((title) => title.match(/(?:병원명|기관명)\s*[:：]\s*(.+)$/)?.[1]
    ?? title.match(/^(.+?(?:안과|의원|병원|치과|한의원|센터))(?=[\s_·-]*(?:촬영|콘티|$))/)?.[1]).find(Boolean);
  return { conti, extraColumns: [...extra.values()], ...(hospitalName ? { hospitalName: hospitalName.trim() } : {}) };
}

function readChecklist(sheet: Sheet, sheetName: string, fromOlivia: boolean): ContiExcelChecklistItem[] {
  const labelHeaders = new Set(["항목", "확인사항", "체크리스트", "준비사항", "체크항목"]);
  const headerIndex = sheet.rows.findIndex((row) => row.some((cell) => labelHeaders.has(normalizeHeader(cell))));
  const header = headerIndex >= 0 ? sheet.rows[headerIndex] : [];
  const column = (...names: string[]) => header.findIndex((cell) => names.includes(normalizeHeader(cell)));
  const labelColumn = header.findIndex((cell) => labelHeaders.has(normalizeHeader(cell)));
  const notesColumn = column("비고", "메모");
  const groupColumn = column("구분");
  const completedColumn = column("완료", "확인");
  const assigneeColumn = column("담당", "담당자");
  const items: ContiExcelChecklistItem[] = [];
  for (const row of sheet.rows.slice(headerIndex + 1)) {
    const values = row.filter((entry) => entry.trim()).map((entry) => entry.trim());
    const item = (labelColumn < 0 ? values.join(" · ") : row[labelColumn])?.trim();
    if (!item || item === sheetName.trim() || values.some((entry) => TOTAL_ROW.test(entry)) || (fromOlivia && item.endsWith(` · ${sheetName}`))) continue;
    const notes = row[notesColumn]?.trim();
    const assignee = row[assigneeColumn]?.trim();
    items.push({
      item,
      ...(notes ? { notes } : {}),
      ...(/^(완료|체크|✓|true|1)$/i.test(row[completedColumn]?.trim() ?? "") ? { completed: true } : {}),
      ...(assignee ? { assignee } : {}),
      ...(fromOlivia && row[groupColumn] === "장면 준비" ? { derived: true } : {}),
    });
  }
  return items;
}

export function parseContiExcel(bytes: Uint8Array, filename: string): ContiExcelImport {
  if (!/\.(xlsx|xls|csv)$/i.test(filename)) throw new Error(".xlsx, .xls, .csv 파일을 올려 주세요.");
  if (!bytes.length || bytes.length > MAX_CONTI_EXCEL_BYTES) throw new Error("파일은 4.4MB 이하로 준비해 주세요.");
  let workbook: XLSX.WorkBook;
  try {
    workbook = loadWorkbook(bytes, filename);
  } catch {
    throw new Error("엑셀 파일을 읽을 수 없습니다. 파일 형식을 확인해 주세요.");
  }
  const [firstSheet, ...otherSheets] = workbook.SheetNames;
  if (!firstSheet) throw new Error("'장면' 열을 찾지 못했습니다.");
  const scenes = readScenes(readSheet(workbook.Sheets[firstSheet]));
  const fromOlivia = workbook.Props?.Author === CONTI_EXCEL_CREATOR;
  const checklist = otherSheets.flatMap((name) => {
    const sheet = readSheet(workbook.Sheets[name]);
    if (fromOlivia && name === "당일 타임테이블" && sheet.rows.some((row) => row.includes("메이크업(병행)"))) return [];
    return readChecklist(sheet, name, fromOlivia);
  });
  const hospitalName = scenes.hospitalName ?? filename.match(/^(.+?(?:안과|의원|병원|치과|한의원|센터))(?=[\s_·-]*(?:촬영|콘티|\.))/)?.[1];
  return { ...scenes, checklist, ...(hospitalName ? { hospitalName } : {}) };
}
