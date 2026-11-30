#!/usr/bin/env node

import { loadEnvConfig } from "@next/env";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { getPersonSelectRoots, resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import type { PhotoXmpRatingWriteResult } from "@/lib/photo-bridge/xmpRatingWriteTypes";
import { normalizePhotoXmpRatingWritePayload } from "@/lib/remote-jobs/photoXmpRatingWriteRequestPayload";
import type { RemoteJobProgressStage } from "@/lib/remote-jobs/progress";

const execFileAsync = promisify(execFile);
const JPG = /\.jpe?g$/iu;
const XMP = /\.xmp$/iu;

function key(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase("en-US");
}

async function exiftool(args: string[], allowPartial = false): Promise<string> {
  try {
    const { stdout } = await execFileAsync("exiftool", args, { maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (cause) {
    const failure = cause as NodeJS.ErrnoException & { stdout?: string };
    if (failure.code === "ENOENT") throw new Error("맥 스튜디오에 exiftool 설치 필요(brew install exiftool)");
    // ExifTool exits nonzero when one of several files failed. Verify each target below.
    if (allowPartial && typeof failure.code === "number") return failure.stdout ?? "";
    throw cause;
  }
}

async function findRatingFiles(root: string, requested: ReadonlySet<string>) {
  const foundNames = new Set<string>();
  const jpgs: string[] = [];
  const sidecars: string[] = [];
  const directories = [root];
  for (let index = 0; index < directories.length; index += 1) {
    const directory = directories[index];
    const entries = await readdir(directory, { withFileTypes: true });
    const matchedStems = new Set<string>();
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "@eaDir" && entry.name !== "#recycle") directories.push(absolutePath);
      } else if (entry.isFile() && JPG.test(entry.name) && requested.has(key(entry.name))) {
        foundNames.add(key(entry.name));
        matchedStems.add(key(path.parse(entry.name).name));
        jpgs.push(absolutePath);
      }
    }
    for (const entry of entries) {
      if (entry.isFile() && !entry.name.startsWith("._") && XMP.test(entry.name) && matchedStems.has(key(path.parse(entry.name).name))) {
        sidecars.push(path.join(directory, entry.name));
      }
    }
  }
  return { foundNames, jpgs, sidecars };
}

type ProgressCallback = (stage: RemoteJobProgressStage, message: string) => void;

export async function executePhotoXmpRatingWrite(
  input: Record<string, unknown>,
  onProgress?: ProgressCallback,
): Promise<PhotoXmpRatingWriteResult> {
  const { remote_path: remotePath, file_names: fileNames, rating } = normalizePhotoXmpRatingWritePayload(input);
  const rootId = remotePath.split("/")[0];
  if (!getPersonSelectRoots().some((root) => root.id === rootId)) throw new Error("허용된 저장소를 선택해 주세요.");
  const { canonicalPath } = await resolvePhotoWorkPath(remotePath);
  await exiftool(["-ver"]);

  onProgress?.("SCANNING", `확정 JPG ${fileNames.length}장 찾는 중`);
  const files = await findRatingFiles(canonicalPath, new Set(fileNames.map(key)));
  const candidates = [...files.jpgs, ...files.sidecars];
  const targets = candidates.filter((file) => !/[\0\r\n]/u.test(file));
  const verified = new Set<string>();
  if (targets.length) {
    const tempDirectory = await mkdtemp(path.join(tmpdir(), "olivia-xmp-rating-"));
    try {
      const listPath = path.join(tempDirectory, "files.txt");
      // ExifTool accepts one argument per line. Every entry is an absolute path from readdir.
      await writeFile(listPath, `${targets.join("\n")}\n`, { mode: 0o600 });
      onProgress?.("ORGANIZING", `JPG ${files.jpgs.length}장에 별점 ${rating} 기록 중`);
      await exiftool(["-@", listPath, `-XMP-xmp:Rating=${rating}`, "-P", "-overwrite_original"], true);

      onProgress?.("VERIFYING", "기록한 별점 확인 중");
      const output = await exiftool(["-@", listPath, "-j", "-G1", "-n", "-XMP-xmp:Rating"], true);
      const entries = output.trim() ? JSON.parse(output) as Record<string, unknown>[] : [];
      for (const row of entries) {
        if (typeof row.SourceFile === "string" && row["XMP-xmp:Rating"] === rating) verified.add(row.SourceFile);
      }
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  }

  return {
    ok: true,
    status: "PHOTO_XMP_RATING_WRITE_COMPLETED",
    rating,
    foundCount: files.jpgs.length,
    verifiedCount: files.jpgs.filter((file) => verified.has(file)).length,
    sidecarFoundCount: files.sidecars.length,
    sidecarVerifiedCount: files.sidecars.filter((file) => verified.has(file)).length,
    missingFileNames: fileNames.filter((name) => !files.foundNames.has(key(name))),
    mismatchedFileNames: candidates.filter((file) => !verified.has(file)).map((file) => path.relative(canonicalPath, file)),
  };
}

async function main() {
  loadEnvConfig(process.cwd());
  const { values } = parseArgs({
    options: {
      "remote-path": { type: "string" },
      "file-names-json": { type: "string" },
      rating: { type: "string" },
    },
  });
  const result = await executePhotoXmpRatingWrite({
    remote_path: values["remote-path"],
    file_names: JSON.parse(values["file-names-json"] ?? "null"),
    rating: values.rating === undefined ? undefined : Number(values.rating),
  }, (stage, message) => {
    process.stderr.write(`OLIVIA_REMOTE_PROGRESS ${JSON.stringify({ stage, message })}\n`);
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((cause: unknown) => {
    const error = cause instanceof Error ? cause.message : String(cause);
    process.stdout.write(`${JSON.stringify({ ok: false, status: "PHOTO_XMP_RATING_WRITE_FAILED", error })}\n`);
    process.exitCode = 1;
  });
}
