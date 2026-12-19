import { constants } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyOrMovePreservingMetadata } from "@/lib/selectMatch/node/preservedFileOperation";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), open: vi.fn(fs.open), link: vi.fn(fs.link), copyFile: vi.fn(fs.copyFile) };
});

const { rename: realRename, copyFile: realCopyFile } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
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

  function disableRenameAndLinks() {
    vi.mocked(rename).mockRejectedValue(ioError());
    vi.mocked(link).mockRejectedValue(Object.assign(new Error("SMB link unavailable"), { code: "ENOTSUP" }));
  }

  it("uses an exclusive copy and preserves historical mtime when SMB lacks hard links", async () => {
    disableRenameAndLinks();
    const old = new Date("2020-10-10T10:10:10Z");
    await utimes(source, old, old);
    vi.mocked(copyFile).mockImplementationOnce(async (from, to, flags) => {
      await realCopyFile(from, to, flags);
      const serverTime = new Date("2025-01-01T00:00:00Z");
      await utimes(to, serverTime, serverTime);
    });

    await expect(copy()).resolves.toMatchObject({ moved: false, attributeVerified: true });
    expect(link).toHaveBeenCalled();
    expect(copyFile).toHaveBeenCalledWith(expect.any(String), expect.any(String), constants.COPYFILE_EXCL);
    expect((await stat(destination)).mtimeMs).toBe(old.getTime());
    expect((await stat(source)).mtimeMs).toBe(old.getTime());
    await expectCopy(bytes);
  });

  it("keeps a foreign file that wins the fallback copy race", async () => {
    disableRenameAndLinks();
    const rival = Buffer.from("foreign data");
    vi.mocked(copyFile).mockImplementationOnce(async (from, to, flags) => {
      await writeFile(to, rival, { flag: "wx" });
      await realCopyFile(from, to, flags);
    });
    await expect(copy()).rejects.toThrow();
    expect(copyFile).toHaveBeenCalledWith(expect.any(String), expect.any(String), constants.COPYFILE_EXCL);
    await expectCopy(rival);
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
