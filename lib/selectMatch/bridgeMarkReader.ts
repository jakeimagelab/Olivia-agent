import {
  PERSON_SELECT_RAW_LABEL_NAMES,
  type PersonSelectRawColorLabel,
} from "@/lib/person-select/rawMatch";
import type { AdobeBridgeMark } from "@/lib/selectMatch/bridgeMarkTypes";

export function readRatingFromXmpText(text: string): number | null {
  const match = text.match(/xmp:Rating[^>]*>\s*([1-5])\s*</i)
    ?? text.match(/xmp:Rating\s*=\s*["']([1-5])["']/i);
  return match ? Number(match[1]) : null;
}

function labelFromXmp(text: string) {
  const match = text.match(/xmp:Label[^>]*>\s*([^<]+?)\s*</i)
    ?? text.match(/xmp:Label\s*=\s*["']([^"']+)["']/i);
  return match?.[1].trim().toLocaleLowerCase("en-US");
}

export function hasPurpleAdobeLabel(text: string) {
  return ["purple", "to do", "보라", "보라색"].includes(labelFromXmp(text) ?? "");
}

export function readColorLabelFromXmpText(text: string): PersonSelectRawColorLabel | null {
  const oliviaCode = text.match(/olivia:ColorCode[^>]*>\s*([6-9])\s*</i)
    ?? text.match(/olivia:ColorCode\s*=\s*["']([6-9])["']/i);
  if (oliviaCode) return Number(oliviaCode[1]) as PersonSelectRawColorLabel;
  const label = labelFromXmp(text);
  const found = ([6, 7, 8, 9] as const).find(
    (value) => PERSON_SELECT_RAW_LABEL_NAMES[value].toLocaleLowerCase("en-US") === label,
  );
  return found ?? null;
}

export function readBridgeMarkFromXmpText(text: string): AdobeBridgeMark {
  return { rating: readRatingFromXmpText(text), colorLabel: readColorLabelFromXmpText(text) };
}

export function isFileSystemNotFoundError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "NotFoundError"
    : Boolean(error && typeof error === "object" && "name" in error && (error as { name?: unknown }).name === "NotFoundError");
}

export async function findBridgeMarkSidecar(
  directory: FileSystemDirectoryHandle,
  basename: string,
): Promise<File | null> {
  for (const extension of [".xmp", ".XMP"]) {
    try {
      const handle = await directory.getFileHandle(`${basename}${extension}`);
      return await handle.getFile();
    } catch (error) {
      if (!isFileSystemNotFoundError(error)) throw error;
    }
  }
  return null;
}

export async function readBridgeMarkSidecar(
  directory: FileSystemDirectoryHandle,
  basename: string,
): Promise<AdobeBridgeMark> {
  const file = await findBridgeMarkSidecar(directory, basename);
  return file ? readBridgeMarkFromXmpText(await file.text()) : { rating: null, colorLabel: null };
}

export async function readRatingSidecar(
  directory: FileSystemDirectoryHandle,
  basename: string,
): Promise<number | null> {
  return (await readBridgeMarkSidecar(directory, basename)).rating;
}

export async function readBridgeMarkEmbedded(file: File): Promise<AdobeBridgeMark> {
  const buffer = await file.slice(0, 1024 * 1024).arrayBuffer();
  return readBridgeMarkFromXmpText(new TextDecoder("utf-8", { fatal: false }).decode(buffer));
}

export async function readBridgeMarkFromJpegHeader(file: File): Promise<AdobeBridgeMark> {
  const header = await file.slice(0, 128 * 1024).arrayBuffer();
  const view = new DataView(header);
  if (view.byteLength >= 4 && view.getUint16(0) === 0xffd8) {
    for (let offset = 2; offset + 4 <= view.byteLength;) {
      if (view.getUint8(offset) !== 0xff) break;
      const marker = view.getUint8(offset + 1);
      if (marker === 0xff) { offset += 1; continue; }
      if (marker === 0xda || marker === 0xd9) {
        // JPEG metadata precedes the first scan. Compressed pixels are not XMP.
        return readBridgeMarkFromXmpText(new TextDecoder().decode(new Uint8Array(header, 0, offset)));
      }
      const length = view.getUint16(offset + 2);
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  if (file.size <= header.byteLength) return readBridgeMarkFromXmpText(new TextDecoder().decode(header));
  return readBridgeMarkEmbedded(file);
}

export async function readRatingEmbedded(file: File): Promise<number | null> {
  return (await readBridgeMarkEmbedded(file)).rating;
}
