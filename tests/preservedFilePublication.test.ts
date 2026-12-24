import { constants } from "node:fs";
import { execFileSync } from "node:child_process";
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyOrMovePreservingMetadata, prepareVerifiedMoveCopy, removeSourceAfterVerifiedCopies, restoreCreationTime } from "@/lib/selectMatch/node/preservedFileOperation";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), open: vi.fn(fs.open), link: vi.fn(fs.link) };
});

const { rename: realRename } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const ioError = () => Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO", syscall: "rename" });

describe.runIf(process.platform === "darwin")("RAW copy publication on SMB", () => {
  const bytes = Buffer.from("original raw");
  const name = "A.ARW";
  let root: string;
  let source: string;
  let destinationDirectory: string;
  let destination: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "olivia-publication-")));
    source = path.join(root, name);
    destinationDirectory = path.join(root, "Selected_RAW", "고객");
    destination = path.join(destinationDirectory, name);
    await mkdir(destinationDirectory, { recursive: true });
    await writeFile(source, bytes);
  });

  afterEach(async () => {
    vi.resetAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  const copy = () => copyOrMovePreservingMetadata({ source, destinationDirectory, move: false });

  async function expectCopy(expected: Buffer) {
    expect(await readFile(source)).toEqual(bytes);
    expect(await readFile(destination)).toEqual(expected);
    expect(await readdir(destinationDirectory)).toEqual([name]);
  }

  it("closes the exclusive reservation before the SMB rename", async () => {
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      const calls = vi.mocked(open).mock;
      const index = calls.calls.findIndex(([file, flags]) => file === to && flags === "wx");
      expect(index).toBeGreaterThanOrEqual(0);
      const handle = await calls.results[index].value;
      expect(handle.fd).toBe(-1);
      await realRename(from, to);
    });
    await copy();
    expect(rename).toHaveBeenCalledOnce();
    await expectCopy(bytes);
  });

  // 2026-12-24 사용자 리포트: 촬영 뒤에 NAS로 옮겨 생성일이 수정일보다 늦은 RAW는 "생성일 불일치"로 이동이 멈췄다.
  describe("a RAW created on this disk after it was shot", () => {
    const shot = new Date("2026-12-23T01:00:00Z");
    const added = new Date("2026-12-24T00:00:00Z");
    beforeEach(async () => {
      await utimes(source, shot, shot);
      await restoreCreationTime(source, added.getTime());
      expect(await stat(source)).toMatchObject({ birthtimeMs: added.getTime(), mtimeMs: shot.getTime() });
    });

    it("keeps both dates through a verified move", async () => {
      const original = await prepareVerifiedMoveCopy({ source, metadata: await lstat(source), destinationDirectory });
      await expect(removeSourceAfterVerifiedCopies({ original, companion: null, destinationDirectory })).resolves.toBe(true);
      expect(await stat(destination)).toMatchObject({ birthtimeMs: added.getTime(), mtimeMs: shot.getTime() });
      expect(await readFile(destination)).toEqual(bytes);
      await expect(stat(source)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("restores the creation date that touch overwrites, without changing the modification date", async () => {
      await writeFile(destination, bytes);
      execFileSync("/usr/bin/touch", ["-r", source, destination]);
      expect((await stat(destination)).birthtimeMs).toBe(shot.getTime());
      await restoreCreationTime(destination, added.getTime());
      expect(await stat(destination)).toMatchObject({ birthtimeMs: added.getTime(), mtimeMs: shot.getTime() });
    });
  });

  function disableRenameAndLinks() {
    vi.mocked(rename).mockRejectedValue(ioError());
    vi.mocked(link).mockRejectedValue(Object.assign(new Error("SMB link unavailable"), { code: "ENOTSUP" }));
  }

  it("uses an exclusive copy and preserves historical mtime when SMB lacks hard links", async () => {
    disableRenameAndLinks();
    const old = new Date("2020-10-10T10:10:10Z");
    await utimes(source, old, old);
    const finderInfo = "415257203842494d000000000000000000000000000000000000000000000000";
    execFileSync("/usr/bin/xattr", ["-wx", "com.apple.FinderInfo", finderInfo, source]);
    await expect(copy()).resolves.toMatchObject({ moved: false, attributeVerified: true });
    expect(link).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(destination,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, expect.any(Number));
    expect(execFileSync("/usr/bin/xattr", ["-px", "com.apple.FinderInfo", destination], { encoding: "utf8" })
      .replace(/\s/gu, "").toLowerCase()).toBe(finderInfo);
    expect((await stat(destination)).mtimeMs).toBe(old.getTime());
    expect((await stat(source)).mtimeMs).toBe(old.getTime());
    await expectCopy(bytes);
  });

  it("keeps a foreign file that wins the fallback copy race", async () => {
    disableRenameAndLinks();
    const rival = Buffer.from("foreign data");
    vi.mocked(link).mockImplementationOnce(async () => {
      await writeFile(destination, rival, { flag: "wx" });
      throw Object.assign(new Error("SMB link unavailable"), { code: "ENOTSUP" });
    });
    await expect(copy()).rejects.toThrow();
    expect(open).toHaveBeenCalledWith(destination,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, expect.any(Number));
    await expectCopy(rival);
  });

  it("reports an existing byte-identical copy that lost its Finder file type without changing either file", async () => {
    const finderInfo = "415257203842494d000000000000000000000000000000000000000000000000";
    execFileSync("/usr/bin/xattr", ["-wx", "com.apple.FinderInfo", finderInfo, source]);
    await writeFile(destination, bytes);
    const old = new Date("2020-10-10T10:10:10Z");
    await Promise.all([utimes(source, old, old), utimes(destination, old, old)]);
    await expect(copy()).rejects.toThrow("com.apple.FinderInfo");
    await expectCopy(bytes);
    expect(execFileSync("/usr/bin/xattr", [destination], { encoding: "utf8" })).not.toContain("com.apple.FinderInfo");
  });

  it.each(["transient", "persistent", "already committed"])("recovers from rename EIO (%s) and remains idempotent", async (fault) => {
    if (fault === "transient") vi.mocked(rename).mockRejectedValueOnce(ioError());
    if (fault === "persistent") vi.mocked(rename).mockRejectedValue(ioError());
    if (fault === "already committed") {
      vi.mocked(rename).mockImplementationOnce(async (from, to) => {
        await realRename(from, to);
        throw ioError();
      });
    }

    await expect(copy()).resolves.toMatchObject({ moved: false, attributeVerified: true });
    expect(rename).toHaveBeenCalled();
    await expectCopy(bytes);
    const first = await stat(destination);
    await expect(copy()).resolves.toMatchObject({ alreadyExisted: true, moved: false });
    expect((await stat(destination)).ino).toBe(first.ino);
    await expectCopy(bytes);
  });

  it.each(["", "foreign  raw"])("leaves a racing destination intact after EIO (%j)", async (contents) => {
    const rival = path.join(root, "rival.ARW");
    await writeFile(rival, contents);
    const original = await stat(rival);
    vi.mocked(rename).mockImplementationOnce(async (_from, to) => {
      await realRename(rival, to);
      throw ioError();
    });

    await expect(copy()).rejects.toThrow();
    expect((await stat(destination)).ino).toBe(original.ino);
    await expectCopy(Buffer.from(contents));
  });

  it("does not accept a same-size replacement after an ambiguous rename", async () => {
    const changed = Buffer.alloc(bytes.length, 0x2a);
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      await realRename(from, to);
      const metadata = await stat(to);
      await writeFile(to, changed);
      await utimes(to, metadata.atime, metadata.mtime);
      throw ioError();
    });

    await expect(copy()).rejects.toThrow();
    await expectCopy(changed);
  });
});
