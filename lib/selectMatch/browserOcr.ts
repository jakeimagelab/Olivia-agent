export async function prepareScreenshotForOcr(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("이미지 파일만 선택할 수 있습니다.");
  const bitmap = await createImageBitmap(file);
  const maxSide = 2400;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("이미지를 처리하지 못했습니다.");
  }
  context.fillStyle = "#FFFFFF";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (value) => value ? resolve(value) : reject(new Error("이미지를 처리하지 못했습니다.")),
      "image/jpeg",
      0.92,
    );
  });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("이미지를 처리하지 못했습니다."));
    reader.onerror = () => reject(reader.error ?? new Error("이미지를 처리하지 못했습니다."));
    reader.readAsDataURL(blob);
  });
}

export async function readScreenshotFileNames(file: File, signal?: AbortSignal): Promise<string[]> {
  const imageBase64 = await prepareScreenshotForOcr(file);
  const response = await fetch("/api/select-match/ocr-filenames", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageBase64 }),
    signal,
  });
  const data = await response.json().catch(() => null) as { ok?: boolean; filenames?: unknown; error?: unknown } | null;
  if (!response.ok || !data?.ok || !Array.isArray(data.filenames)) {
    throw new Error(typeof data?.error === "string" ? data.error : "이미지 속 파일명 분석에 실패했습니다.");
  }
  return data.filenames.filter((name): name is string => typeof name === "string");
}
