import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveDroppedRawSearchFolder } from "@/lib/photo-bridge/browserRawSearchFolder";
import { runRemoteRawMatchCopy } from "@/lib/selectMatch/remoteRawMatch";
vi.mock("@/lib/photo-bridge/browserRawSearchFolder", () => ({ resolveDroppedRawSearchFolder: vi.fn() }));
vi.mock("@/lib/selectMatch/remoteRawMatch", () => ({ runRemoteRawMatchCopy: vi.fn() }));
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
  const output = raw.folder("Selected_RAW");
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
  });

  it("matches composed and decomposed stems while retaining the original RAW filename", async () => {
    const { jpg, raw, output, verify, signal } = fixture();
    const rawName = "유동균.e01.CR3".normalize("NFD");
    jpg.file("유동균.E01.JpEg");
    raw.file(rawName);
    const plan = await verify();
    expect(plan.rows).toEqual([{ jpgPath: "유동균.E01.JpEg", rawPaths: [rawName], status: "matched" }]);
    expect(plan.files[0].raw.relativePath).toBe(rawName);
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
    expect(plan.files).toHaveLength(1);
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
    expect(await executeLocalFileMatch(plan, "copy", signal, ignoreProgress, true)).toMatchObject({
      completed: 0, failures: [{ message: expect.stringContaining("RAW 또는 셀렉 결과가 바뀌었습니다") }],
    });
    jpg.files.delete("R5K05250.xmp");
    await expect(executeLocalFileMatch(plan, "copy", signal, ignoreProgress, true)).rejects.toThrow("사이드카를 찾을 수 없습니다");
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
    expect(plan.files).toHaveLength(1);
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
    expect(plan.files).toHaveLength(1);
    expect(await output.files.get("R5K05499.ARW")!.text()).toBe("RAW + EXIF altered");
    expect(output.folders.has("DSC00909.ARW")).toBe(true);
  });

  it("revalidates after execution starts and reports collisions introduced after preview", async () => {
    const { output, verify, signal, pair } = fixture();
    pair();
    const plan = await verify();
    output.file("r5k05250.arw", "RAW - EXIF fixture");
    const result = await executeLocalFileMatch(plan, "copy", signal, ignoreProgress, true);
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

  it.each(["copy", "move"] as const)("dispatches %s to Mac Studio without writing or removing browser files", async (action) => {
    const { raw, output, verify, signal, pair } = fixture();
    pair();
    vi.mocked(resolveDroppedRawSearchFolder).mockResolvedValue({ sourceKind: "nas", path: "/Volumes/Work/RAW", label: "RAW" });
    vi.mocked(runRemoteRawMatchCopy).mockResolvedValue({ ok: true, status: "PHOTO_RAW_MATCH_COPY_COMPLETED", outputDir: "/Volumes/Work/RAW/Selected_RAW", copied: action === "copy" ? 1 : 0, rawMoved: action === "move" ? 1 : 0, alreadyCopied: 0, jpgMoved: 0, xmpMoved: 0, failed: 0, failures: [], warnings: [], attributePassed: 1, attributeFailed: 0, logPath: "" });
    const plan = await verify();
    expect(await executeLocalFileMatch(plan, action, signal, ignoreProgress, true)).toEqual({ action, completed: 1, skipped: 0, failures: [] });
    expect(runRemoteRawMatchCopy).toHaveBeenCalledWith(expect.objectContaining({ rawRootPath: "/Volumes/Work/RAW", items: [expect.objectContaining({ rawPath: "R5K05250.ARW", destDir: "Selected_RAW", rawAction: action, rawExpectedLastModifiedMs: 100 })] }), expect.objectContaining({ workerOnline: true }));
    expect(output.files.size).toBe(0);
    expect(raw.removals).toEqual([]);
    expect(raw.files.has("R5K05250.ARW")).toBe(true);
  });

  it("does not transfer RAW with an offline worker", async () => {
    const { output, verify, signal, pair } = fixture();
    pair();
    vi.mocked(runRemoteRawMatchCopy).mockClear();
    await expect(executeLocalFileMatch(await verify(), "copy", signal, ignoreProgress, false)).rejects.toThrow("Mac Studio Worker");
    expect(runRemoteRawMatchCopy).not.toHaveBeenCalled();
    expect(output.files.size).toBe(0);
  });
});
