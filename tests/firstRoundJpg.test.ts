import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeRemoteJobRequestPayload } from "@/lib/remote-jobs/requestPayload";
import { FIRST_ROUND_JPG_ACTION, matchFirstRoundJpgs } from "@/lib/photo-workspace/firstRoundJpg";
import { moveFirstRoundJpgsOnWorker } from "@/lib/photo-workspace/node/firstRoundJpgWorker";

describe("1차작업본 파일명 매칭", () => {
  it("한 장으로 확인된 JPG만 이동 대상으로 잡는다", () => {
    const normalizedName = "촬영.JPG";
    const candidates = [
      { name: normalizedName, path: "카메라1/" + normalizedName },
      { name: "중복.JPG", path: "카메라1/중복.JPG" },
      { name: "중복.JPG", path: "카메라2/중복.JPG" },
      { name: "기존.JPG", path: "카메라2/기존.JPG" },
      { name: "중복참조.jpg", path: "카메라2/중복참조.jpg" },
    ];
    const { matches, result } = matchFirstRoundJpgs([
      "촬영.jpeg".normalize("NFD"), "중복.JPG", "없음.JPG", "기존.jpeg", "중복참조.JPG", "중복참조.jpeg",
    ], candidates, ["기존.JPG"]);
    expect(matches).toEqual([candidates[0]]);
    expect(result.issues).toMatchObject([
      { name: "중복.JPG", kind: "duplicate", detail: "카메라1/중복.JPG · 카메라2/중복.JPG" },
      { name: "없음.JPG", kind: "missing" },
      { name: "기존.jpeg", kind: "conflict" },
      { name: "중복참조.JPG", kind: "duplicate" },
    ]);
  });

  it("작업 경로와 JPG 파일명만 워커로 보낸다", () => {
    const payload = { source_relative_path: "2026/촬영", reference_names: ["R5K05250.JPG"] };
    expect(normalizeRemoteJobRequestPayload(FIRST_ROUND_JPG_ACTION, { ...payload, reference_root: "입력된 폴더" })).toEqual(payload);
    expect(() => normalizeRemoteJobRequestPayload(FIRST_ROUND_JPG_ACTION, { ...payload, source_relative_path: "../외부" })).toThrow();
    expect(() => normalizeRemoteJobRequestPayload(FIRST_ROUND_JPG_ACTION, { ...payload, reference_names: ["경로/R5K05250.JPG"] })).toThrow();
    expect(() => normalizeRemoteJobRequestPayload(FIRST_ROUND_JPG_ACTION, { ...payload, reference_names: ["R5K05250.CR3"] })).toThrow();
  });

  it.runIf(process.platform === "darwin")("실제 JPG를 1차보정본에 옮기고 동명 및 다른 차수의 파일을 보존한다", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-first-round-"));
    const shootPath = "1208_테스트촬영";
    const shoot = path.join(root, shootPath);
    const jpgs = path.join(shoot, "JPG전체");
    const output = path.join(jpgs, "1차보정본");
    const file = (parent: string, name: string) => path.join(jpgs, parent, name);
    vi.stubEnv("SOURCE_ROOT", root);
    try {
      await Promise.all(["카메라1", "카메라2", "1차보정본", "2차보정본"].map((folder) => mkdir(path.join(jpgs, folder), { recursive: true })));
      await Promise.all([
        writeFile(file("카메라1", "R5K05250.JPG"), "newly organized JPG"),
        writeFile(file("카메라1", "duplicate.JPG"), "camera one"),
        writeFile(file("카메라2", "duplicate.JPG"), "camera two"),
        writeFile(file("카메라2", "exists.JPG"), "not yet moved"),
        writeFile(file("1차보정본", "exists.JPG"), "already delivered"),
        writeFile(file("2차보정본", "later.JPG"), "second round"),
        writeFile(path.join(shoot, "R5K05250.CR3"), "RAW fixture"),
      ]);
      const payload = {
        source_relative_path: shootPath,
        reference_names: ["r5k05250.jpeg", "duplicate.JPG", "exists.JPG", "later.JPG"],
      };
      const result = await moveFirstRoundJpgsOnWorker(payload);
      expect(result).toMatchObject({
        moved: 1,
        issues: [{ kind: "duplicate", name: "duplicate.JPG" }, { kind: "conflict", name: "exists.JPG" }, { kind: "missing", name: "later.JPG" }],
      });
      expect(await readdir(path.join(jpgs, "카메라1"))).toEqual(["duplicate.JPG"]);
      expect(await readFile(path.join(output, "R5K05250.JPG"), "utf8")).toBe("newly organized JPG");
      expect(await readFile(file("1차보정본", "exists.JPG"), "utf8")).toBe("already delivered");
      expect(await readFile(file("카메라2", "exists.JPG"), "utf8")).toBe("not yet moved");
      expect(await readFile(file("2차보정본", "later.JPG"), "utf8")).toBe("second round");
      expect(await readFile(path.join(shoot, "R5K05250.CR3"), "utf8")).toBe("RAW fixture");
      expect(await moveFirstRoundJpgsOnWorker(payload)).toMatchObject({ moved: 0 });
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { force: true, recursive: true });
    }
  });
});
