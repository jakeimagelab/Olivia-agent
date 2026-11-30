const EXIF_HEADER = "Exif\0\0";

/** Locate the JPEG referenced by IFD1. All offsets are relative to the TIFF header. */
export function embeddedBridgeThumbnail(header: ArrayBuffer): Blob | null {
  const view = new DataView(header);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let offset = 2; offset + 4 <= view.byteLength;) {
    if (view.getUint8(offset) !== 0xff) return null;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xda || marker === 0xd9) return null;
    const length = view.getUint16(offset + 2);
    if (length < 2) return null;
    const end = offset + 2 + length;
    if (end > view.byteLength) return null;
    const data = offset + 4;
    if (marker === 0xe1 && data + 14 <= end
      && EXIF_HEADER.split("").every((character, index) => view.getUint8(data + index) === character.charCodeAt(0))) {
      const tiff = data + 6;
      const order = view.getUint16(tiff);
      const little = order === 0x4949;
      if ((!little && order !== 0x4d4d) || view.getUint16(tiff + 2, little) !== 42) return null;
      const ifd0 = tiff + view.getUint32(tiff + 4, little);
      if (ifd0 < tiff + 8 || ifd0 + 2 > end) return null;
      const next = ifd0 + 2 + view.getUint16(ifd0, little) * 12;
      if (next + 4 > end) return null;
      const ifd1 = tiff + view.getUint32(next, little);
      if (ifd1 < tiff + 8 || ifd1 + 2 > end) return null;
      const count = view.getUint16(ifd1, little);
      if (ifd1 + 2 + count * 12 > end) return null;
      let jpegOffset = 0;
      let jpegLength = 0;
      for (let index = 0; index < count; index += 1) {
        const entry = ifd1 + 2 + index * 12;
        if (view.getUint16(entry + 2, little) !== 4 || view.getUint32(entry + 4, little) !== 1) continue;
        const tag = view.getUint16(entry, little);
        if (tag === 0x0201) jpegOffset = view.getUint32(entry + 8, little);
        if (tag === 0x0202) jpegLength = view.getUint32(entry + 8, little);
      }
      const start = tiff + jpegOffset;
      if (!jpegOffset || jpegLength < 4 || start + jpegLength > end || view.getUint16(start) !== 0xffd8) return null;
      return new Blob([header.slice(start, start + jpegLength)], { type: "image/jpeg" });
    }
    offset = end;
  }
  return null;
}
