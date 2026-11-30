export {};

const worker = self as unknown as {
  onmessage: ((event: MessageEvent<File>) => void) | null;
  postMessage: (value: { blob: Blob } | { error: string }) => void;
};

worker.onmessage = async ({ data: file }) => {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const scale = Math.min(1, 420 / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("썸네일 그리기 기능을 사용할 수 없습니다.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      worker.postMessage({ blob: await canvas.convertToBlob({ type: "image/jpeg", quality: 0.78 }) });
    } finally {
      bitmap.close();
    }
  } catch (error) {
    worker.postMessage({ error: error instanceof Error ? error.message : "썸네일을 만들지 못했습니다." });
  }
};
