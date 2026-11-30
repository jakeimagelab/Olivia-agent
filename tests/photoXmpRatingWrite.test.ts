import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";
import { normalizeRemoteJobRequestPayload } from "@/lib/remote-jobs/requestPayload";
import { normalizeRemoteJobAction } from "@/lib/remote-jobs/requestValidation";
import { executePhotoXmpRatingWrite } from "../scripts/photo-xmp-rating-write-runner";

const action = "PHOTO_XMP_RATING_WRITE";
const remote_path = "root-0/1118_테스트/JPG전체";
const xmp = '<?xml version="1.0"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="2"/></rdf:RDF></x:xmpmeta>';
const haveExifTool = spawnSync("exiftool", ["-ver"]).status === 0;
const temporary: string[] = [];

async function fixtureRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "olivia-rating-test-"));
  temporary.push(root);
  vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([root]));
  return root;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe("Bridge XMP rating write", () => {
  it("validates the root, JPG filenames and integer rating, and selects the worker runner", () => {
    expect(normalizeRemoteJobAction(action)).toBe(action);
    const payload = normalizeRemoteJobRequestPayload(action, { remote_path, file_names: ["A.JPEG", "a.jpeg"], rating: 0 });
    expect(payload).toEqual({ remote_path, file_names: ["a.jpeg"], rating: 0 });
    expect(createRunnerInvocation({ action, payload }, "/repo")?.args).toEqual([
      "--import", "tsx", "/repo/scripts/photo-xmp-rating-write-runner.ts",
      "--remote-path", remote_path, "--file-names-json", '["a.jpeg"]', "--rating", "0",
    ]);
    expect(() => normalizeRemoteJobRequestPayload(action, { remote_path: "/Volumes", file_names: ["A.JPG"], rating: 5 })).toThrow();
    expect(() => normalizeRemoteJobRequestPayload(action, { remote_path: "root-0/../folder", file_names: ["A.JPG"], rating: 5 })).toThrow();
    expect(() => normalizeRemoteJobRequestPayload(action, { remote_path, file_names: ["a/b.JPG"], rating: 5 })).toThrow();
    expect(() => normalizeRemoteJobRequestPayload(action, { remote_path, file_names: ["a\nb.JPG"], rating: 5 })).toThrow();
    expect(() => normalizeRemoteJobRequestPayload(action, { remote_path, file_names: ["A.JPG"], rating: 4.5 })).toThrow();
  });

  it.runIf(haveExifTool)("writes only exact JPG/JPEG names and adjacent sidecars, then verifies every file", async () => {
    const root = await fixtureRoot();
    const jpgRoot = path.join(root, "1118_테스트/JPG전체");
    const scene = path.join(jpgRoot, "한글 이름 씬");
    const other = path.join(jpgRoot, "다른 씬");
    await Promise.all([mkdir(scene, { recursive: true }), mkdir(other, { recursive: true })]);
    const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#777" } }).jpeg().toBuffer();
    const photo = path.join(scene, "R5K00001.JPG");
    const photo2 = path.join(other, "R5K00002.jpeg");
    const unselected = path.join(scene, "R5K000010.JPG");
    const before = await Promise.all([
      writeFile(photo, jpeg),
      writeFile(photo2, jpeg),
      writeFile(unselected, jpeg),
      writeFile(path.join(scene, "r5k00001.XMP"), xmp),
      writeFile(path.join(other, "r5k00001.xmp"), xmp),
      writeFile(path.join(scene, "._R5K00001.JPG"), jpeg),
      writeFile(path.join(other, "R5K00003.JPG"), "not a JPEG"),
    ]).then(() => stat(photo));

    const result = await executePhotoXmpRatingWrite({
      remote_path,
      file_names: ["r5k00001.jpg", "R5K00002.JPEG", "R5K00003.JPG", "missing.JPG"],
      rating: 5,
    });
    expect(result).toMatchObject({
      foundCount: 3,
      verifiedCount: 2,
      sidecarFoundCount: 1,
      sidecarVerifiedCount: 1,
      missingFileNames: ["missing.JPG"],
      mismatchedFileNames: ["다른 씬/R5K00003.JPG"],
    });
    expect(Math.floor((await stat(photo)).mtimeMs / 1000)).toBe(Math.floor(before.mtimeMs / 1000));
    const untouched = spawnSync("exiftool", ["-j", "-G1", "-n", "-XMP-xmp:Rating", unselected, path.join(other, "r5k00001.xmp")], { encoding: "utf8" }).stdout;
    const ratings = JSON.parse(untouched) as { "XMP-xmp:Rating"?: number }[];
    expect(ratings.map((entry) => entry["XMP-xmp:Rating"])).toEqual([undefined, 2]);
  });

  it("reports the Mac Studio ExifTool installation command when it is missing", async () => {
    const root = await fixtureRoot();
    vi.stubEnv("PATH", root);
    await mkdir(path.join(root, "1118_테스트/JPG전체"), { recursive: true });
    await expect(executePhotoXmpRatingWrite({ remote_path, file_names: ["A.JPG"], rating: 5 }))
      .rejects.toThrow("brew install exiftool");
  });
});
