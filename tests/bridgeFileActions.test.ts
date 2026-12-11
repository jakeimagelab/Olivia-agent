import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_FILE_ACTION } from "@/lib/photo-bridge/fileActions";
import { normalizeRemoteJobRequestPayload } from "@/lib/remote-jobs/requestPayload";
import { executeWorkerBuiltIn } from "@/lib/remote-jobs/node/workerBuiltIns";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";

let root: string | undefined;

async function fixture() {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "olivia-bridge-files-")));
  const source = path.join(root, "Source");
  const destination = path.join(root, "Destination");
  await Promise.all([mkdir(source), mkdir(destination)]);
  vi.stubEnv("SOURCE_ROOT", root);
  const photo = path.join(source, "A.JPG");
  await writeFile(photo, "original JPEG bytes");
  const { size, mtimeMs: lastModified } = await stat(photo);
  const payload = { source: "Source", files: [{ relativePath: "A.JPG", size, lastModified }] };
  return { photo, source, destination, payload };
}

function run(input: Record<string, unknown>) {
  const job = { action: BRIDGE_FILE_ACTION, payload: normalizeRemoteJobRequestPayload(BRIDGE_FILE_ACTION, input) };
  expect(createRunnerInvocation(job, "/fixture")).toBeNull();
  return executeWorkerBuiltIn(job, { workerId: "studio" });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe("Bridge context file actions", () => {
  it.runIf(process.platform === "darwin")("copies the exact file, verifies it, and rejects an existing destination", async () => {
    const { photo, destination, payload } = await fixture();
    const input = { ...payload, action: "copy", destination: "Destination" };
    expect(await run(input)).toMatchObject({ completed: 1, failures: [] });
    expect(await readFile(path.join(destination, "A.JPG"))).toEqual(await readFile(photo));
    await expect(run({ ...payload, action: "move", destination: "Destination" })).rejects.toThrow("같은 이름");
    await expect(readFile(photo, "utf8")).resolves.toBe("original JPEG bytes");
  });

  it("renames without changing the extension, then moves the file out of the source folder", async () => {
    const { photo, source, destination, payload } = await fixture();
    expect(await run({ ...payload, action: "rename", renameStem: "새 이름" })).toMatchObject({ completed: 1 });
    await expect(stat(photo)).rejects.toMatchObject({ code: "ENOENT" });
    const renamed = path.join(source, "새 이름.JPG");
    const { size, mtimeMs: lastModified } = await stat(renamed);
    expect(await run({ ...payload, action: "move", destination: "Destination", files: [{ relativePath: "새 이름.JPG", size, lastModified }] }))
      .toMatchObject({ completed: 1 });
    await expect(readFile(path.join(destination, "새 이름.JPG"), "utf8")).resolves.toBe("original JPEG bytes");
  });

  it("moves a deleted photo to a recoverable location", async () => {
    const { photo, payload } = await fixture();
    const result = await run({ ...payload, action: "trash" });
    expect(result).toMatchObject({ completed: 1, trashPath: expect.stringMatching(/^Source\/\.olivia-trash\//u) });
    await expect(stat(photo)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(root!, String(result.trashPath), "A.JPG"), "utf8")).resolves.toBe("original JPEG bytes");
  });

  it("keeps the original when a file has changed since selection", async () => {
    const { photo, payload } = await fixture();
    await writeFile(photo, "changed file");
    await expect(run({ ...payload, action: "trash" })).rejects.toThrow("파일이 바뀌었습니다");
    await expect(readFile(photo, "utf8")).resolves.toBe("changed file");
  });

  it("rejects files outside the selected folder and commands masquerading as photos", async () => {
    const { payload } = await fixture();
    for (const relativePath of ["../outside.JPG", ".olivia-trash/A.JPG", "command.sh"]) {
      const files = [{ ...payload.files[0], relativePath }];
      expect(() => normalizeRemoteJobRequestPayload(BRIDGE_FILE_ACTION, { ...payload, action: "trash", files })).toThrow();
    }
  });
});
