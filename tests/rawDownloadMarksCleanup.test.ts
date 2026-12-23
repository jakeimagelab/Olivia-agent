import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, realpath, link, symlink, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeRemoteJobRequestPayload } from "@/lib/remote-jobs/requestPayload";
import { RAW_DOWNLOAD_MARKS_CLEANUP_ACTION } from "@/lib/selectMatch/rawDownloadMarks";
import { cleanRawDownloadMarks } from "@/lib/selectMatch/node/rawDownloadMarksCleanup";
import { readFileAttributeSnapshot, verifyFileAttributeSnapshot } from "@/lib/selectMatch/node/rawMatchFileAttributes";

const quarantine = "com.apple.quarantine";
const whereFroms = "com.apple.metadata:kMDItemWhereFroms";

describe("RAW download markers", () => {
  it("accepts only a Selected_RAW worker folder", () => {
    expect(normalizeRemoteJobRequestPayload(RAW_DOWNLOAD_MARKS_CLEANUP_ACTION, { outputDir: "/Volumes/Work/Project/Selected_RAW" })).toEqual({ outputDir: "/Volumes/Work/Project/Selected_RAW" });
    for (const outputDir of ["/Volumes/Work/Originals", "/Volumes/Work/../Selected_RAW", "/Volumes/Work/./Selected_RAW", "Selected_RAW"]) {
      expect(() => normalizeRemoteJobRequestPayload(RAW_DOWNLOAD_MARKS_CLEANUP_ACTION, { outputDir })).toThrow();
    }
  });

  it("rejects both download markers even when inherited from a RAW source", () => {
    const snapshot = { size: 10, mtimeSeconds: 100, birthtimeSeconds: 100, device: 1, xattrs: { [quarantine]: "1234", [whereFroms]: "abcd" } };
    expect(verifyFileAttributeSnapshot(snapshot, snapshot, false, true)).toMatchObject({ ok: false, reasons: ["복사본에 격리 속성이 추가됨", "복사본에 다운로드 출처 속성이 추가됨"] });
  });

  it.runIf(process.platform === "darwin")("removes only the two marked attributes from result RAWs and leaves originals, hard links and non-RAWs intact", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "olivia-clean-raw-")));
    vi.stubEnv("SOURCE_ROOT", root);
    try {
      const output = path.join(root, "Selected_RAW");
      const nested = path.join(output, "person");
      await mkdir(nested, { recursive: true });
      const raw = path.join(nested, "R5K07132.ARW");
      const original = path.join(root, "R5K07133.ARW");
      const jpg = path.join(output, "other.JPG");
      const pristine = path.join(output, "clean.ARW");
      const bytes = Buffer.from("RAW fixture data");
      for (const file of [raw, original, jpg, pristine]) await writeFile(file, bytes);
      for (const file of [raw, original, jpg]) {
        execFileSync("/usr/bin/xattr", ["-w", quarantine, "0081;00000000;Chrome;", file]);
        execFileSync("/usr/bin/xattr", ["-w", whereFroms, "https://olivia.photoclinic.kr", file]);
      }
      execFileSync("/usr/bin/xattr", ["-w", "com.olivia.test", "keep", raw]);
      await link(original, path.join(output, "hardlink.ARW"));
      await symlink(original, path.join(output, "symlink.ARW"));
      const before = await readFileAttributeSnapshot(raw);
      const beforeStat = await stat(raw);
      const result = await cleanRawDownloadMarks(output);
      expect(result).toMatchObject({ cleaned: 1, alreadyClean: 1, failed: 2 });
      const after = await readFileAttributeSnapshot(raw);
      const expected = { ...before.xattrs };
      delete expected[quarantine]; delete expected[whereFroms];
      expect(after.xattrs).toEqual(expected);
      expect(await readFile(raw)).toEqual(bytes);
      expect((await stat(raw)).mtimeMs).toBe(beforeStat.mtimeMs);
      expect((await readFileAttributeSnapshot(original)).xattrs[quarantine]).toBeDefined();
      expect((await readFileAttributeSnapshot(jpg)).xattrs[whereFroms]).toBeDefined();
      expect(await cleanRawDownloadMarks(output)).toMatchObject({ cleaned: 0, alreadyClean: 2, failed: 2 });
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});
