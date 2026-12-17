import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeBrowserBridgeRawMatch, previewBrowserBridgeRawMatch } from "@/lib/selectMatch/browserBridgeRawMatch";
import {
  ensureLocalFolderPermission,
  executeLocalFileMatch,
  openLocalMatchOutputFolder,
  verifyLocalFileMatch,
} from "@/lib/selectMatch/localFileMatch";

class TestFolder {
  readonly kind = "directory";
  readonly files = new Map<string, File>();
  readonly folders = new Map<string, TestFolder>();
  readonly removals: string[] = [];
  writable = true;
  readable = true;
  writeError?: string;
  failWriteFor?: string;
  mountOffline = false;
  failRemoval = false;
  corruptWrite = false;
  beforeRemove?: (name: string) => void;

  constructor(readonly name: string, readonly parent?: TestFolder) {}

  handle() {
    return this as unknown as FileSystemDirectoryHandle;
  }

  async queryPermission({ mode }: { mode: "read" | "readwrite" }) {
    return this.readable && (mode === "read" || this.writable) ? "granted" : "denied";
  }

  requestPermission = this.queryPermission;

  file(name: string, bytes: BlobPart = "RAW + EXIF fixture", lastModified = 100) {
    this.files.set(name, new File([bytes], name, { lastModified }));
  }

  folder(name: string) {
    const existing = this.folders.get(name);
    if (existing) return existing;
    const child = new TestFolder(name, this);
    this.folders.set(name, child);
    return child;
  }

  async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
    if (this.files.has(name)) throw new DOMException("Not a directory", "TypeMismatchError");
    const folder = this.folders.get(name);
    if (!folder && !options?.create) throw new DOMException("Missing", "NotFoundError");
    return (folder ?? this.folder(name)).handle();
  }

  async isSameEntry(other: FileSystemHandle) {
    return other === this.handle();
  }

  async resolve(handle: FileSystemDirectoryHandle) {
    let current: TestFolder | undefined = handle as unknown as TestFolder;
    const segments: string[] = [];
    while (current && current !== this) {
      segments.unshift(current.name);
      current = current.parent;
    }
    return current === this ? segments : null;
  }

  async getFileHandle(name: string, options?: FileSystemGetFileOptions): Promise<FileSystemFileHandle> {
    if (this.folders.has(name)) throw new DOMException("Not a file", "TypeMismatchError");
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException("Missing", "NotFoundError");
      this.file(name, "", 1);
    }
    const handle = {
      name,
      kind: "file",
      directory: this,
      isSameEntry: async (other: { directory?: TestFolder; name?: string }) => other.directory === this && other.name === name,
      getFile: async () => {
        const file = this.files.get(name);
        if (!file) throw new DOMException("Missing", "NotFoundError");
        return file;
      },
      createWritable: async () => {
        const parts: BlobPart[] = [];
        return new WritableStream<Uint8Array>({
          write: (chunk) => {
            if (this.writeError && (!this.failWriteFor || name === this.failWriteFor)) throw new Error(this.writeError);
            parts.push(new Uint8Array(chunk));
          },
          close: () => {
            const bytes = new Blob(parts);
            this.file(name, this.corruptWrite ? new Uint8Array(bytes.size) : bytes, 2);
          },
        });
      },
    };
    return handle as unknown as FileSystemFileHandle;
  }

  async *entries(): AsyncIterableIterator<[string, FileSystemHandle]> {
    if (this.mountOffline) throw new DOMException("NAS volume disconnected", "NotReadableError");
    for (const [name, folder] of this.folders) yield [name, folder.handle()];
    for (const name of this.files.keys()) yield [name, await this.getFileHandle(name)];
  }

  async removeEntry(name: string) {
    this.removals.push(name);
    this.beforeRemove?.(name);
    if (this.failRemoval) throw new DOMException("Removal denied", "NotAllowedError");
    this.files.delete(name);
  }
}

function fixture() {
  const jpg = new TestFolder("셀렉 JPG");
  const raw = new TestFolder("RAW");
  const output = new TestFolder("Selected_RAW");
  const folders = { jpgFolder: jpg.handle(), rawFolder: raw.handle(), outputFolder: output.handle() };
  const signal = new AbortController().signal;
  const verify = () => verifyLocalFileMatch(folders, signal);
  const pair = (stem = "R5K05250") => {
    jpg.file(`${stem}.JPG`, "jpg");
    raw.file(`${stem}.ARW`);
  };
  return { jpg, raw, output, folders, signal, verify, pair };
}

const ignoreProgress = () => undefined;
beforeEach(() => {
  vi.stubGlobal("navigator", { locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() } });
});
afterEach(() => vi.unstubAllGlobals());

describe("local file matching", () => {
  it("copies only unambiguous matches and their sidecars from the dropped RAW folder", async () => {
    const { raw, signal } = fixture();
    const shoot = raw.folder("Shoot");
    shoot.file("DSC0100.ARW", "RAW");
    shoot.file("DSC0100.xmp", "sidecar");
    shoot.file("DSC0200.ARW");
    raw.folder("Other").file("DSC0200.ARW");
    const files = ["dsc0100", "DSC0200", "DSC0300"].map((name) => ({ name }));
    const preview = () => previewBrowserBridgeRawMatch(raw.handle(), files, true, "Selected_RAW", signal);
    const first = await preview();
    expect(first.result).toMatchObject({ preview: { found: 1 }, missing: 1, duplicates: 1 });
    expect(raw.folders.has("Selected_RAW")).toBe(false);
    expect(await executeBrowserBridgeRawMatch(first.plan, "copy", signal)).toMatchObject({ copied: 1, failed: 0 });
    const output = raw.folders.get("Selected_RAW")!;
    expect([...output.files.keys()]).toEqual(["DSC0100.ARW", "DSC0100.xmp"]);
    expect(await output.files.get("DSC0100.xmp")?.text()).toBe("sidecar");
    expect(shoot.files.has("DSC0100.ARW")).toBe(true);
    expect(await executeBrowserBridgeRawMatch((await preview()).plan, "copy", signal)).toMatchObject({ copied: 0, alreadyCopied: 1 });
  });

  it("browser RAW move verifies every copy before removing RAWs and keeps source XMPs", async () => {
    const { raw, signal } = fixture();
    const shoot = raw.folder("Shoot");
    shoot.file("DSC0100.ARW", "first RAW");
    shoot.file("DSC0100.xmp", "sidecar");
    shoot.file("DSC0200.ARW", "second RAW");
    const files = ["DSC0100", "DSC0200"].map((name) => ({ name }));
    const { plan, result } = await previewBrowserBridgeRawMatch(raw.handle(), files, true, "Selected_RAW", signal);
    const expectedOutput = ["DSC0100.ARW", "DSC0100.xmp", "DSC0200.ARW"];
    expect(result.preview?.movable).toBe(2);
    shoot.beforeRemove = () => {
      const output = raw.folders.get("Selected_RAW")!;
      expect([...output.files.keys()].sort()).toEqual(expectedOutput);
      expect(output.files.get("DSC0200.ARW")?.size).toBe(shoot.files.get("DSC0200.ARW")?.size);
    };

    expect(await executeBrowserBridgeRawMatch(plan, "move", signal)).toMatchObject({ moved: 2, failed: 0 });
    expect(shoot.removals).toEqual(["DSC0100.ARW", "DSC0200.ARW"]);
    expect([...shoot.files.keys()]).toEqual(["DSC0100.xmp"]);
    const output = raw.folders.get("Selected_RAW")!;
    expect(await output.files.get("DSC0100.xmp")?.text()).toBe("sidecar");
    expect(await output.files.get("DSC0100.ARW")?.text()).toBe("first RAW");
    expect(await output.files.get("DSC0200.ARW")?.text()).toBe("second RAW");
  });

  it("browser RAW move preserves every original after the second copy fails and can retry with the identical first copy", async () => {
    const { raw, signal } = fixture();
    raw.file("DSC0100.ARW", "first RAW");
    raw.file("DSC0200.ARW", "second RAW");
    const files = ["DSC0100", "DSC0200"].map((name) => ({ name }));
    const output = raw.folder("Selected_RAW");
    output.writeError = "NAS disconnected on second write";
    output.failWriteFor = "DSC0200.ARW";
    const preview = () => previewBrowserBridgeRawMatch(raw.handle(), files, true, "Selected_RAW", signal);

    expect(await executeBrowserBridgeRawMatch((await preview()).plan, "move", signal)).toMatchObject({ moved: 0, failed: 1 });
    expect(raw.removals).toEqual([]);
    expect([...raw.files.keys()]).toEqual(["DSC0100.ARW", "DSC0200.ARW"]);
    expect(await output.files.get("DSC0100.ARW")?.text()).toBe("first RAW");

    output.writeError = undefined;
    const retry = await preview();
    expect(retry.result).toMatchObject({ alreadyCopied: 1, preview: { movable: 2 } });
    expect(await executeBrowserBridgeRawMatch(retry.plan, "move", signal)).toMatchObject({ moved: 2, failed: 0 });
    expect(raw.removals).toEqual(["DSC0100.ARW", "DSC0200.ARW"]);
    expect(await output.files.get("DSC0100.ARW")?.text()).toBe("first RAW");
    expect(await output.files.get("DSC0200.ARW")?.text()).toBe("second RAW");
  });

  it("browser RAW move rejects a destination collision that appears after preview", async () => {
    const { raw, signal } = fixture();
    raw.file("DSC0100.ARW", "first RAW");
    const { plan } = await previewBrowserBridgeRawMatch(raw.handle(), [{ name: "DSC0100" }], true, "Selected_RAW", signal);
    const output = raw.folder("Selected_RAW");
    output.file("DSC0100.ARW", "different RAW");

    await expect(executeBrowserBridgeRawMatch(plan, "move", signal)).rejects.toThrow("미리 확인");
    expect(raw.removals).toEqual([]);
    expect(await raw.files.get("DSC0100.ARW")?.text()).toBe("first RAW");
    expect(await output.files.get("DSC0100.ARW")?.text()).toBe("different RAW");
  });

  it("browser RAW move preserves the next original if its verified copy is overwritten without changing size or mtime", async () => {
    const { raw, signal } = fixture();
    raw.file("DSC0100.ARW", "first RAW");
    raw.file("DSC0200.ARW", "second RAW");
    const files = ["DSC0100", "DSC0200"].map((name) => ({ name }));
    const { plan } = await previewBrowserBridgeRawMatch(raw.handle(), files, true, "Selected_RAW", signal);
    raw.beforeRemove = (name) => {
      if (name !== "DSC0100.ARW") return;
      const output = raw.folders.get("Selected_RAW")!;
      const verified = output.files.get("DSC0200.ARW")!;
      output.file(verified.name, "broken RAW", verified.lastModified);
      expect(output.files.get(verified.name)?.size).toBe(verified.size);
    };

    expect(await executeBrowserBridgeRawMatch(plan, "move", signal)).toMatchObject({ moved: 1, failed: 1 });
    expect(raw.removals).toEqual(["DSC0100.ARW"]);
    expect(await raw.files.get("DSC0200.ARW")?.text()).toBe("second RAW");
    expect(await raw.folders.get("Selected_RAW")?.files.get("DSC0200.ARW")?.text()).toBe("broken RAW");
  });

  it("finds 17 selected JPGs across nested RAW folders and copies the exact filenames and bytes", async () => {
    const { jpg, raw, output, verify, signal } = fixture();
    const stems = ["R5K05250", "R5K05499", "DSC00909", "DSC01219",
      ...Array.from({ length: 13 }, (_, index) => `R5K${6300 + index}`)];
    const extensions = ["aRw", "CR2", "cr3", "NeF", "rAf", "DNG", "rW2", "ORF"];
    for (const [index, stem] of stems.entries()) {
      jpg.folder("선택").file(`${stem.toLowerCase()}.${index % 2 ? "jPeG" : "JPG"}`, "jpg");
      raw.folder("촬영").folder(String(index)).file(`${stem}.${extensions[index % extensions.length]}`, `RAW/EXIF ${index}`);
    }
    raw.file("R5K05250.xmp", "ratings ignored");
    jpg.file("DSC08905.PNG", "ignored");
    const plan = await verify();
    expect(plan.counts).toEqual({ matched: 17, missing: 0, duplicate: 0, conflict: 0, existing: 0 });
    expect(plan.transferCount).toBe(17);
    expect(plan.expectedBytes).toBe(stems.reduce((size, _, index) => size + `RAW/EXIF ${index}`.length, 0));
    expect(output.files.size).toBe(0);
    const progress = vi.fn();
    expect(await executeLocalFileMatch(plan, "copy", signal, progress)).toEqual({ action: "copy", completed: 17, skipped: 0, failures: [] });
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ processed: 17, completed: 17, total: 17, errors: 0 }));
    expect(await output.files.get("R5K05250.aRw")!.text()).toBe("RAW/EXIF 0");
    expect(raw.folder("촬영").folder("0").files.has("R5K05250.aRw")).toBe(true);
  });

  it("matches composed and decomposed stems while retaining the original RAW filename", async () => {
    const { jpg, raw, output, verify, signal } = fixture();
    const rawName = "유동균.e01.CR3".normalize("NFD");
    jpg.file("유동균.E01.JpEg");
    raw.file(rawName);
    const plan = await verify();
    expect(plan.rows).toEqual([{ jpgPath: "유동균.E01.JpEg", rawPaths: [rawName], status: "matched" }]);
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({ completed: 1 });
    expect([...output.files.keys()]).toEqual([rawName]);
  });

  it("uses XMP ratings beside the JPGs and copies only rated matches", async () => {
    const { jpg, raw, output, verify, signal, pair } = fixture();
    jpg.folder("셀렉").file("유동균.JPEG", "jpg");
    jpg.folder("셀렉").file("유동균.jpeg.XmP".normalize("NFD"), '<rdf:Description xmp:Rating="5" />');
    raw.folder("촬영").file("유동균.NEF");
    pair("R5K05499");
    const plan = await verify();
    expect(plan).toMatchObject({ jpgCount: 2, usesSidecarRatings: true, transferCount: 1 });
    expect(plan.rows).toEqual([{ jpgPath: "셀렉/유동균.JPEG", rawPaths: ["촬영/유동균.NEF"], status: "matched" }]);
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({ completed: 1, failures: [] });
    expect([...output.files.keys()]).toEqual(["유동균.NEF"]);
  });

  it("uses RAW sidecars as a fallback and respects an explicit unrated JPG sidecar", async () => {
    const { jpg, raw, verify, pair } = fixture();
    pair();
    pair("R5K05499");
    pair("DSC00909");
    raw.file("R5K05250.ARW.XMP", "<xmp:Rating>1</xmp:Rating>");
    raw.file("R5K05499.xmp", '<rdf:Description xmp:Rating="5" />');
    jpg.file("R5K05499.JPG.xmp", '<rdf:Description xmp:Rating="0" />');
    raw.folder("다른 촬영 폴더").file("DSC00909.xmp", '<rdf:Description xmp:Rating="5" />');
    const plan = await verify();
    expect(plan).toMatchObject({ jpgCount: 3, usesSidecarRatings: true });
    expect(plan.rows.map(({ jpgPath }) => jpgPath)).toEqual(["R5K05250.JPG"]);
  });

  it("selects no JPGs when paired sidecars are unrated", async () => {
    const { jpg, verify, pair } = fixture();
    pair();
    jpg.file("R5K05250.xmp", '<rdf:Description xmp:Rating="0" />');
    const plan = await verify();
    expect(plan).toMatchObject({ jpgCount: 1, usesSidecarRatings: true, transferCount: 0, rows: [] });
  });

  it("reads Adobe UTF-16 sidecars collected in a different subfolder of a selected directory", async () => {
    const { raw, folders, signal, pair } = fixture();
    pair();
    pair("DSC00909");
    const xml = '<rdf:Description xmlns:camera="http://ns.adobe.com/xap/1.0/" camera:Rating="5" />';
    const bytes = new Uint8Array(2 + xml.length * 2);
    bytes.set([0xff, 0xfe]);
    for (let index = 0; index < xml.length; index += 1) bytes[2 + index * 2] = xml.charCodeAt(index);
    raw.folder("Adobe Sidecars").file("R5K05250.ARW.XMP", bytes);
    const plan = await verifyLocalFileMatch(folders, signal, "rated");
    expect(plan.rows.map((row) => row.jpgPath)).toEqual(["R5K05250.JPG"]);
  });

  it("reads a JPEG APP1 XMP rating and never falls back to the entire folder in Adobe mode", async () => {
    const { jpg, folders, signal, pair } = fixture();
    pair();
    pair("DSC00909");
    expect((await verifyLocalFileMatch(folders, signal, "rated")).rows).toEqual([]);
    const packet = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<rdf:Description xmp:Rating="4" />');
    const jpgBytes = new Uint8Array(8 + packet.length);
    jpgBytes.set([0xff, 0xd8, 0xff, 0xe1, 0, packet.length + 2]);
    jpgBytes.set(packet, 6);
    jpgBytes.set([0xff, 0xd9], 6 + packet.length);
    jpg.file("R5K05250.JPG", jpgBytes);
    expect((await verifyLocalFileMatch(folders, signal, "rated")).rows.map(({ jpgPath }) => jpgPath)).toEqual(["R5K05250.JPG"]);
    expect((await verifyLocalFileMatch(folders, signal, "folder")).rows).toHaveLength(2);
  });

  it("does not copy if the sidecar rating changes or the sidecar is removed after preview", async () => {
    const { jpg, output, verify, signal, pair } = fixture();
    pair();
    jpg.file("R5K05250.xmp", '<rdf:Description xmp:Rating="5" />');
    const plan = await verify();
    jpg.file("R5K05250.xmp", '<rdf:Description xmp:Rating="0" />');
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({
      completed: 0, failures: [{ message: expect.stringContaining("별점 또는 셀렉 JPG가 바뀌었습니다") }],
    });
    jpg.files.delete("R5K05250.xmp");
    await expect(executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).rejects.toThrow("사이드카를 찾을 수 없습니다");
    expect(output.files.size).toBe(0);
  });

  it("leaves duplicate and missing RAWs out of execution, including case-only names on a case-sensitive disk", async () => {
    const { jpg, raw, output, verify, signal, pair } = fixture();
    pair();
    jpg.file("R5K05499.JPG");
    raw.folder("a").file("R5K05499.CR3");
    raw.folder("a").file("r5k05499.cr3");
    jpg.file("DSC00909.JPG");
    const plan = await verify();
    expect(plan.counts).toMatchObject({ matched: 1, missing: 1, duplicate: 1 });
    expect(plan.rows.find(({ status }) => status === "duplicate")?.rawPaths).toHaveLength(2);
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({ completed: 1, failures: [] });
    expect([...output.files.keys()]).toEqual(["R5K05250.ARW"]);
  });

  it("never overwrites files or folders with the same normalized name and skips byte-identical files", async () => {
    const { output, verify, signal, pair } = fixture();
    pair();
    pair("R5K05499");
    pair("DSC00909");
    output.file("r5k05250.arw");
    output.file("R5K05499.ARW", "RAW + EXIF altered");
    output.folder("DSC00909.ARW");
    const plan = await verify();
    expect(plan.counts).toMatchObject({ existing: 1, conflict: 2 });
    expect(plan.expectedBytes).toBe(0);
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({ skipped: 1, completed: 0, failures: [] });
    expect(await output.files.get("R5K05499.ARW")!.text()).toBe("RAW + EXIF altered");
    expect(output.folders.has("DSC00909.ARW")).toBe(true);
  });

  it("revalidates after execution starts and reports collisions introduced after preview", async () => {
    const { output, verify, signal, pair } = fixture();
    pair();
    const plan = await verify();
    output.file("r5k05250.arw", "RAW - EXIF fixture");
    const result = await executeLocalFileMatch(plan, "copy", signal, ignoreProgress);
    expect(result).toMatchObject({ completed: 0, skipped: 0, failures: [{ path: "R5K05250.ARW" }] });
    expect(await output.files.get("r5k05250.arw")!.text()).toBe("RAW - EXIF fixture");
  });

  it("skips picked output subtrees and prior Selected_RAW outputs while reusing existing output folders", async () => {
    const { raw, folders, signal, pair } = fixture();
    pair();
    raw.folder("Selected_RAW2").folder("카메라").file("R5K05250.ARW");
    const projectOutput = raw.folder("직접 정한 결과");
    projectOutput.file("R5K05250.ARW");
    folders.outputFolder = projectOutput.handle();
    const plan = await verifyLocalFileMatch(folders, signal);
    expect(plan.counts).toMatchObject({ existing: 1, duplicate: 0 });
    expect(await openLocalMatchOutputFolder(raw.handle(), "직접 정한 결과")).toBe(projectOutput.handle());
    expect(await openLocalMatchOutputFolder(raw.handle(), "Selected_RAW")).toBe(raw.folder("Selected_RAW").handle());
  });

  it("rejects output equal to or encompassing either input folder", async () => {
    const { jpg, folders, signal } = fixture();
    await expect(verifyLocalFileMatch({ ...folders, outputFolder: jpg.handle() }, signal)).rejects.toThrow("상위 폴더");
    const parent = new TestFolder("프로젝트");
    const rawFolder = parent.folder("RAW").handle();
    await expect(verifyLocalFileMatch({ ...folders, rawFolder, outputFolder: parent.handle() }, signal)).rejects.toThrow("상위 폴더");
  });

  it("leaves originals readable after a mid-copy failure and supports retry", async () => {
    const { raw, output, verify, signal, pair } = fixture();
    pair();
    const plan = await verify();
    output.writeError = "쓰기 도중 디스크 연결 끊김";
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({
      completed: 0, failures: [{ path: "R5K05250.ARW", message: output.writeError }],
    });
    expect(output.files.size).toBe(0);
    expect(await raw.files.get("R5K05250.ARW")!.text()).toBe("RAW + EXIF fixture");
    output.writeError = undefined;
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).toMatchObject({ completed: 1, failures: [] });
  });

  it("checks the results again before reporting a completed batch", async () => {
    const { raw, output, verify, signal, pair } = fixture();
    pair();
    const result = await executeLocalFileMatch(await verify(), "copy", signal, ({ processed, currentFile }) => {
      if (processed === 1 && currentFile === "R5K05250.ARW") output.files.delete(currentFile);
    });
    expect(result).toMatchObject({ completed: 0, failures: [{ message: expect.stringContaining("최종 결과") }] });
    expect(raw.files.has("R5K05250.ARW")).toBe(true);
  });

  it("does a single copy and verified removal for two JPGs pointing to the same RAW on another root", async () => {
    const { jpg, raw, output, verify, signal, pair } = fixture();
    pair("DSC01219");
    jpg.folder("다른 셀렉").file("dsc01219.JPEG", "second jpg");
    raw.beforeRemove = (name) => {
      expect(output.files.get(name)?.size).toBe(raw.files.get(name)?.size);
    };
    const plan = await verify();
    expect(plan.rows).toHaveLength(2);
    expect(plan.transferCount).toBe(1);
    expect(await executeLocalFileMatch(plan, "move", signal, ignoreProgress)).toEqual({ action: "move", completed: 1, skipped: 0, failures: [] });
    expect(raw.removals).toEqual(["DSC01219.ARW"]);
    expect(raw.files.size).toBe(0);
    expect(await output.files.get("DSC01219.ARW")!.text()).toBe("RAW + EXIF fixture");
    expect(jpg.files.has("DSC01219.JPG")).toBe(true);
  });

  it("preserves the source if the result is corrupted without changing its size", async () => {
    const { raw, output, verify, signal, pair } = fixture();
    pair();
    const plan = await verify();
    output.corruptWrite = true;
    expect(await executeLocalFileMatch(plan, "move", signal, ignoreProgress)).toMatchObject({
      completed: 0, failures: [{ path: "R5K05250.ARW", message: expect.stringContaining("일치하지 않습니다") }],
    });
    expect(raw.removals).toEqual([]);
    expect(await raw.files.get("R5K05250.ARW")!.text()).toBe("RAW + EXIF fixture");
  });

  it("keeps the verified output and original and reports a failed source removal", async () => {
    const { raw, output, verify, signal, pair } = fixture();
    pair();
    raw.failRemoval = true;
    const result = await executeLocalFileMatch(await verify(), "move", signal, ignoreProgress);
    expect(result).toMatchObject({ completed: 0, failures: [{ message: expect.stringContaining("원본 제거에 실패") }] });
    expect(await raw.files.get("R5K05250.ARW")!.text()).toBe(await output.files.get("R5K05250.ARW")!.text());
  });

  it("requires read and write permissions and refuses execution if a mounted share vanishes", async () => {
    const { jpg, raw, output, verify, signal, pair } = fixture();
    pair();
    jpg.readable = false;
    await expect(ensureLocalFolderPermission(jpg.handle(), "read")).rejects.toThrow("읽기 권한");
    const plan = await verify();
    output.writable = false;
    await expect(executeLocalFileMatch(plan, "copy", signal, ignoreProgress)).rejects.toThrow("쓰기 권한");
    output.writable = true;
    raw.writable = false;
    await expect(executeLocalFileMatch(plan, "move", signal, ignoreProgress)).rejects.toThrow("쓰기 권한");
    raw.writable = true;
    raw.mountOffline = true;
    await expect(executeLocalFileMatch(plan, "move", signal, ignoreProgress)).rejects.toThrow("NAS volume disconnected");
    expect(raw.removals).toEqual([]);
    expect(output.files.size).toBe(0);
  });

  it("refuses to move a file if the scan finds a new duplicate or the original has changed", async () => {
    const { raw, output, verify, signal, pair } = fixture();
    pair();
    pair("R5K05499");
    const plan = await verify();
    raw.folder("다른 폴더").file("R5K05250.CR3");
    raw.file("R5K05499.ARW", "new contents", 101);
    const result = await executeLocalFileMatch(plan, "move", signal, ignoreProgress);
    expect(result.failures).toHaveLength(2);
    expect(raw.removals).toEqual([]);
    expect(output.files.size).toBe(0);
  });
});
