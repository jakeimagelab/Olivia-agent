import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import type { ContiStudioDocument } from "@/components/conti/v2/types";
import { parseContiExcel } from "@/lib/conti/excelImport";
import { createContiExcelWorkbook } from "@/lib/conti/excel";
import { buildContiExportModel } from "@/lib/conti/exportModel";
import { deriveContiChecklist } from "@/lib/conti/deriveChecklist";
import { createDefaultContiStudioState } from "@/lib/conti/studioState";

async function xlsx(rows: (string | number | null)[][], merge?: string, checklist?: (string | number | null)[][]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("콘티");
  sheet.addRows(rows);
  if (merge) sheet.mergeCells(merge);
  if (checklist) workbook.addWorksheet("확인 사항").addRows(checklist);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

describe("콘티 엑셀 가져오기", () => {
  it("올리비아 12열의 제목, 빈 줄, 안내, 합계를 건너뛰고 장면을 인식한다", async () => {
    const file = await xlsx([
      ["올리비아 촬영 콘티"],
      ["아래와 같이 촬영합니다"],
      ["No", "구분", "장면", "촬영시간", "분", "사진/영상", "키워드", "설명", "장소", "인물", "환자 역할", "준비사항 (병원요청)"],
      ["001", "공통", "외관", "13:00-14:00", "20분", "사진 + 영상", "진입", "1행\n2행", "입구", "원장", "없음", "가운"],
      [null, null, "※ 안내 문구", null, null],
      [],
      ["002", "공통", "식사", "식사 시간", null, "영상"],
      ["합계", null, null, null, 20],
    ]);
    const parsed = parseContiExcel(file, "올리비아.xlsx");
    expect(parsed.conti).toHaveLength(2);
    expect(parsed.conti[0]).toMatchObject({
      scene_code: "001", group: "공통", name: "외관", fixed_time_text: "13:00-14:00",
      minutes: 20, media: "photo_video", keyword: "진입", description: "1행\n2행",
      space_text: "입구", people_text: "원장", patient_role_text: "없음", preparation_text: "가운",
    });
    expect(parsed.conti[1]).toMatchObject({ minutes: null, media: "video", fixed_time_text: "식사 시간" });
  });

  it("자람 별칭과 병합된 소요시간을 보존하며 구분을 각 장면에 채운다", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("자람");
    sheet.addRows([
      ["자람 촬영"],
      ["번호", "구 분", "장면명", "소요 시간 (분)", "촬영 순서", "담당 코디"],
      [1, "진료", "인사", 30, "첫 순서\n장소 변경", "조연출"],
      [2, null, "진료", null, "바로 이어서", "병원"],
      [3, "공통", "인터뷰", 10, null, "Jake"],
    ]);
    sheet.mergeCells("B3:B4");
    sheet.mergeCells("D3:D4");
    workbook.addWorksheet("확인 사항").addRows([["항목", "비고"], ["진료실 비우기", "오전만"], ["문진표 준비"]]);
    workbook.addWorksheet("별도 메모").addRows([["동의서"], ["가운", "여벌 준비"]]);
    const parsed = parseContiExcel(new Uint8Array(await workbook.xlsx.writeBuffer()), "자람.xlsx");
    expect(parsed.conti[0]).toMatchObject({ minutes: 30, group: "진료", note: "첫 순서\n장소 변경", extra: { "담당 코디": "조연출" } });
    expect(parsed.conti[1]).toMatchObject({ minutes: null, minutesWith: "1", group: "진료", note: "바로 이어서" });
    expect(parsed.checklist).toEqual([{ item: "진료실 비우기", notes: "오전만" }, { item: "문진표 준비" }, { item: "동의서" }, { item: "가운 · 여벌 준비" }]);
  });

  it("더본 형식의 빈 No를 실제 장면 번호로 채우고 .xls와 CSV를 읽는다", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ["더본"],
      ["No", "장 면", "촬영시간", "설명"],
      [null, "진료", "식사 시간", "1행\n2행"],
      [null, "계단", "", "다른 장면"],
    ]), "더본");
    const binary: Uint8Array = XLSX.write(book, { bookType: "biff8", type: "buffer" });
    expect(parseContiExcel(binary, "더본.xls").conti.map((scene) => scene.scene_code)).toEqual(["S1", "S2"]);
    const csv = new TextEncoder().encode('\ufeffNo,장면,설명,비고\r\n001,로비,"처음\n마지막",메모\r\n,외관,,"=1+1"');
    const parsed = parseContiExcel(csv, "더본.csv");
    expect(parsed.conti[0]).toMatchObject({ scene_code: "001", description: "처음\n마지막", extra: { 비고: "메모" } });
    expect(parsed.conti[1]).toMatchObject({ scene_code: "S2", extra: { 비고: "=1+1" } });
  });

  it("서울온안과의 D7:D13 촬영일, 병합 장소와 구분을 채우고 촬영시간과 비고를 구분한다", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("촬영 콘티");
    sheet.addRows([
      ["서울온안과 촬영 콘티"], [], ["No", "구분", "장면", "촬영일", "촬영시간", "분", "장소", "촬영순서"],
      ["S1", "단체", "단체사진"],
      ["S2", "단체", "인포데스크"],
      ["S3", "의료진", "프로필"],
      ["S4", "직원 연출", "장면 4", "2026.12.30 병원 촬영", "13:00", 20, "3층 진료실", "우선"],
      ...Array.from({ length: 6 }, (_, index) => [`S${index + 5}`, null, `장면 ${index + 5}`]),
    ]);
    for (const range of ["B7:B13", "D7:D13", "F7:F13", "G7:G13"]) sheet.mergeCells(range);
    const data = parseContiExcel(new Uint8Array(await workbook.xlsx.writeBuffer()), "서울온안과.xlsx");
    expect(data.hospitalName).toBe("서울온안과");
    expect(data.extraColumns).not.toContain("촬영일");
    expect(data.conti.slice(3).map(({ shoot_day }) => shoot_day)).toEqual(Array(7).fill("2026.12.30 병원 촬영"));
    expect(data.conti[3]).toMatchObject({ minutes: 20, fixed_time_text: "13:00", note: "우선" });
    expect(data.conti[9]).toMatchObject({ minutes: null, minutesWith: "S4", group: "직원 연출", space_text: "3층 진료실", fixed_time_text: "", note: "" });
  });

  it("필수 열과 장면이 누락되면 한국어 이유를 알린다", () => {
    expect(() => parseContiExcel(new TextEncoder().encode("No,설명\n01,입구"), "누락.csv")).toThrow("'장면' 열을 찾지 못했습니다.");
    expect(() => parseContiExcel(new TextEncoder().encode("No,장면\n합계,"), "빈 파일.csv")).toThrow("가져올 콘티 장면이 없습니다.");
  });

  it("그룹색, 분 합계와 체크리스트 포맷으로 내보내고 전체를 다시 읽는다", async () => {
    const file = await xlsx([
      ["No", "장면", "구분", "분", "촬영시간", "사진/영상", "설명", "준비사항", "촬영순서", "병원 코디 지정"],
      ["1", "문진", "진료", 20, "13:00-14:00", "영상", "한 줄\n다음 줄", "혈압계", "미리 확인", "=1+1"],
      ["2", "진료", "진료", null, "", "", "", "", "계속", ""],
      ["3", "광각", "", 10, "식사 시간", "사진", "", "", "", "코디 B"],
    ], "D2:D3", [["항목", "비고", "완료", "담당"], ["대기실", "오후", "완료", "원무"]]);
    const imported = parseContiExcel(file, "처음.xlsx");
    const state = createDefaultContiStudioState();
    state.extraChecklistItems = [{ id: "imported-1", label: "대기실", notes: "오후" }];
    state.checklistCompleted["imported-1"] = true;
    state.checklistAssignees["imported-1"] = "원무";
    const document: ContiStudioDocument = {
      run: { id: "run" },
      groups: [{ id: "g", run_id: "run", name: "진료", sort: 0, color: "#155855" }],
      scenes: imported.conti.map(({ group, extra, minutesWith, ...scene }, sort) => ({
        ...scene, id: `scene-${sort}`, run_id: "run", group_id: group ? "g" : null, sort,
        internal_note: null, procedures: [], template_id: null, completed: false,
        field_sources: { extra, media: "excel", minutes_with: minutesWith },
      })),
      studioState: state,
    };
    const model = buildContiExportModel({ title: "회차", document, checklist: deriveContiChecklist(document.scenes, state), schedule: [] });
    const workbook = createContiExcelWorkbook(model);
    const sheet = workbook.getWorksheet("콘티")!;
    expect(sheet.getCell("B4").fill).toMatchObject({ fgColor: { argb: "FF155855" } });
    expect(sheet.getCell("F5").master.address).toBe("F4");
    expect(sheet.getCell("F7").value).toEqual({ formula: "SUM(F4:F6)", result: 30 });
    expect(sheet.getCell("O4").value).toBe("=1+1");
    expect(workbook.worksheets[1].name).toBe("촬영 준비");
    const reimported = parseContiExcel(new Uint8Array(await workbook.xlsx.writeBuffer()), "다시.xlsx");
    expect(reimported.conti).toEqual(imported.conti);
    expect(reimported.checklist.filter((item) => !item.derived)).toEqual(imported.checklist);
    expect(reimported.checklist.filter((item) => item.derived)).toEqual([{ item: "혈압계", derived: true }]);
  });
});
