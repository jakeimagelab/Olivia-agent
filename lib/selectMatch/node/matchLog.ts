import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import path from "node:path";

const HEADER = ["JPG 이름", "JPG 경로", "JPG 촬영시각", "RAW 경로", "RAW 촬영시각", "결과", "속성 확인"];

export async function writeMatchLog(logPath: string, rows: string[][], detailsHeader?: string): Promise<void> {
  const header = detailsHeader ? [...HEADER, detailsHeader] : HEADER;
  const csv = [header, ...rows].map((columns) => columns.map((value) => `"${value.replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const temporaryPath = path.join(path.dirname(logPath), `.match-log-${randomUUID()}.tmp`);
  const file = await open(temporaryPath, "wx");
  try {
    try {
      await file.writeFile(`\uFEFF${csv}`, "utf8");
    } finally {
      await file.close();
    }
    await rename(temporaryPath, logPath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}
