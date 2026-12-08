import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createPhotoThumbPage } from "@/scripts/photo-thumbs-runner";
import { readPhotoXmpRatings } from "@/scripts/photo-xmp-ratings-runner";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  delete process.env.SOURCE_ROOT;
  delete process.env.OLIVIA_PHOTO_SOURCE_ROOT;
  delete process.env.OLIVIA_PERSON_SELECT_ROOTS;
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "olivia-photo-thumbs-"));
  temporaryDirectories.push(root);
  const folder = path.join(root, "shoot", "JPG전체");
  await mkdir(folder, { recursive: true });
  return { root, folder };
}

describe("photo thumbs runner", () => {
  it("returns a valid empty result before image generation is attached", async () => {
    const { root } = await fixture();
    process.env.SOURCE_ROOT = root;
    const result = await createPhotoThumbPage({ remotePath: "shoot" });
    expect(result).toEqual({ ok: true, folder: "shoot", thumbs: [], total: 0 });
  });

  it("reads JPG files only, ignores hidden files, and returns a 320px JPEG data URL", async () => {
    const { root, folder } = await fixture();
    const original = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#155855" } })
      .withExif({ IFD2: { DateTimeOriginal: "2026:11:10 14:25:36" } })
      .jpeg()
      .toBuffer();
    await writeFile(path.join(folder, "IMG_0001.JPG"), original);
    await writeFile(path.join(folder, "._IMG_0001.JPG"), original);
    await writeFile(path.join(folder, ".DS_Store"), "metadata");
    await writeFile(path.join(folder, "note.txt"), "ignore");

    process.env.SOURCE_ROOT = root;
    const result = await createPhotoThumbPage({ remotePath: "shoot/JPG전체" });
    expect(result.total).toBe(1);
    expect(result.thumbs).toHaveLength(1);
    expect(result.thumbs[0].name).toBe("IMG_0001.JPG");
    expect(result.thumbs[0].timestampSource).toBe("datetime_original");
    const captured = result.thumbs[0].captureTimestamp;
    expect(typeof captured === "number" && new Date(captured).getFullYear()).toBe(2026);
    expect(result.thumbs[0].dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    const output = Buffer.from(result.thumbs[0].dataUrl.split(",")[1], "base64");
    const metadata = await sharp(output).metadata();
    expect(Math.max(metadata.width ?? 0, metadata.height ?? 0)).toBe(320);
  });

  it("lists all JPGs without image or capture data, then reads only the requested thumbnail", async () => {
    const { root, folder } = await fixture();
    process.env.SOURCE_ROOT = root;
    const data = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#155855" } }).jpeg().toBuffer();
    await Promise.all(["R5K05250.JPG", "DSC00909.JPG"].map((file) => writeFile(path.join(folder, file), data)));
    await writeFile(path.join(folder, "R5K05250.xmp"), '<x:xmpmeta><rdf:Description xmp:Rating="5" /></x:xmpmeta>');
    await writeFile(path.join(folder, "DSC00909.xmp"), '<x:xmpmeta><rdf:Description xmp:Rating="4" /></x:xmpmeta>');

    const manifest = await createPhotoThumbPage({ remotePath: "shoot", bridgeMode: "manifest" });
    expect(manifest.thumbs.map((item) => item.relativePath)).toEqual(["JPG전체/DSC00909.JPG", "JPG전체/R5K05250.JPG"]);
    expect(manifest.thumbs.every((item) => item.dataUrl === "" && item.captureTimestamp === undefined)).toBe(true);
    const photoPaths = ["JPG전체/R5K05250.JPG"];
    const visible = await createPhotoThumbPage({ remotePath: "shoot", bridgeMode: "visible", photoPaths });
    expect(visible.thumbs.map((item) => item.relativePath)).toEqual(photoPaths);
    expect(visible.thumbs[0].dataUrl).toContain("data:image/jpeg;base64,");
    expect(visible.thumbs[0].captureTimestamp).toBeUndefined();
    const capture = await createPhotoThumbPage({ remotePath: "shoot", bridgeMode: "capture" });
    expect(capture.thumbs.every((item) => item.dataUrl === "" && typeof item.captureTimestamp === "number")).toBe(true);
    const ratings = await readPhotoXmpRatings({ remotePath: "shoot", photoPaths });
    expect(ratings).toMatchObject({ scoped: true, scanned: 1, ratings: [{ relativePath: photoPaths[0], rating: 5 }] });
  });

  it("reads a virtual person-select root without SOURCE_ROOT", async () => {
    const { root } = await fixture();
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);
    const result = await createPhotoThumbPage({ remotePath: "root-0/shoot" });
    expect(result).toEqual({ ok: true, folder: "root-0/shoot", thumbs: [], total: 0 });
  });

  it("uses a selected folder below JPG전체 without appending JPG전체 again", async () => {
    const { root, folder } = await fixture();
    const groupFolder = path.join(folder, "단체사진");
    await mkdir(groupFolder, { recursive: true });
    const original = await sharp({ create: { width: 240, height: 160, channels: 3, background: "#155855" } })
      .jpeg()
      .toBuffer();
    await writeFile(path.join(groupFolder, "GROUP_0001.JPG"), original);
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);

    const result = await createPhotoThumbPage({ remotePath: "root-0/shoot/JPG전체/단체사진" });

    expect(result.total).toBe(1);
    expect(result.thumbs[0]?.name).toBe("GROUP_0001.JPG");
  });

  it("opens sibling folders without a JPG전체 child, including folders with no JPGs", async () => {
    const { root } = await fixture();
    const edited = path.join(root, "shoot", "보정본");
    await mkdir(edited);
    await mkdir(path.join(root, "shoot", "RAW"));
    await sharp({ create: { width: 120, height: 160, channels: 3, background: "#155855" } })
      .jpeg()
      .toFile(path.join(edited, "EDITED.JPG"));
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);

    const photos = await createPhotoThumbPage({ remotePath: "root-0/shoot/보정본" });
    expect(photos.thumbs.map(({ name }) => name)).toEqual(["EDITED.JPG"]);
    await expect(createPhotoThumbPage({ remotePath: "root-0/shoot/RAW" })).resolves.toMatchObject({ thumbs: [], total: 0 });
  });

  it("reads Adobe sidecar ratings from a virtual person-select root", async () => {
    const { root, folder } = await fixture();
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);
    await writeFile(path.join(folder, "IMG_0002.JPG"), "jpeg placeholder");
    await writeFile(path.join(folder, "IMG_0002.xmp"), '<x:xmpmeta><rdf:Description xmp:Rating="4" /></x:xmpmeta>');
    const result = await readPhotoXmpRatings({ remotePath: "root-0/shoot" });
    expect(result.ratings).toEqual([{ key: "img_0002", name: "IMG_0002.JPG", rating: 4, colorLabel: null, source: "sidecar" }]);
  });

  it("reads RAW sidecar rating and color from a shooting folder", async () => {
    const { root } = await fixture();
    const rawFolder = path.join(root, "shoot", "RAW");
    await mkdir(rawFolder, { recursive: true });
    await writeFile(path.join(rawFolder, "IMG_0003.CR3"), "raw placeholder");
    await writeFile(path.join(rawFolder, "IMG_0003.xmp"), '<x:xmpmeta><rdf:Description xmp:Rating="5" xmp:Label="Select" /></x:xmpmeta>');
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);
    const result = await readPhotoXmpRatings({ remotePath: "root-0/shoot" });
    expect(result.ratings).toContainEqual({ key: "img_0003", name: "IMG_0003.CR3", rating: 5, colorLabel: 6, source: "sidecar" });
  });

  it("reads exact nested JPG paths and purple Adobe labels for chat without reading RAW outputs", async () => {
    const { root, folder } = await fixture();
    const group = path.join(folder, "카메라");
    const raw = path.join(root, "shoot", "Selected_RAW");
    await Promise.all([mkdir(group), mkdir(raw)]);
    await Promise.all([
      writeFile(path.join(group, "R5K05250.JPG"), "fixture JPG"),
      writeFile(path.join(group, "R5K05250.xmp"), '<rdf:Description xmp:Rating="4" xmp:Label="To Do" />'),
      writeFile(path.join(raw, "Ignored.JPG"), "fixture excluded JPG"),
      writeFile(path.join(folder, "DSC00909.CR3"), "fixture RAW"),
    ]);
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);
    await expect(readPhotoXmpRatings({ remotePath: "root-0/shoot", jpgOnly: true })).resolves.toMatchObject({
      jpgOnly: true, scanned: 1, ratings: [{ relativePath: "JPG전체/카메라/R5K05250.JPG", rating: 4, purpleLabel: true }],
    });
  });

  it("keeps traversal and disconnected-drive errors blocked", async () => {
    const { root } = await fixture();
    process.env.SOURCE_ROOT = root;
    await expect(createPhotoThumbPage({ remotePath: "../outside" })).rejects.toThrow("NAS Root 밖");
    process.env.SOURCE_ROOT = path.join(root, "missing-drive");
    await expect(createPhotoThumbPage({ remotePath: "shoot" })).rejects.toThrow("드라이브가 연결되어 있지 않아요");
  });
});
