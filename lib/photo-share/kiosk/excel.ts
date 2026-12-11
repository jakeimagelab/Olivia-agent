import ExcelJS from "exceljs";
import { kioskRequestTime, type KioskRequest } from "./types";

export async function buildKioskRequestsWorkbook(requests: KioskRequest[]) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("메일요청", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [
    { header: "파일명", width: 28 },
    { header: "성함", width: 16 },
    { header: "소속", width: 24 },
    { header: "연락처", width: 22 },
    { header: "메일주소", width: 36 },
    { header: "요청시각", width: 23 },
    { header: "요청ID", width: 39 },
  ];
  sheet.getRow(1).font = { bold: true };
  for (const request of requests) {
    for (const item of request.items) {
      sheet.addRow([
        item.file_name, request.name, request.organization, request.phone,
        request.email, kioskRequestTime(request.created_at), request.id,
      ]);
    }
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
