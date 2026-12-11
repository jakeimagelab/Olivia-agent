import { createWorker, OEM, PSM, type Worker as TesseractWorker } from "tesseract.js";
import type { BridgeOcrWorkerResult } from "../bridgeOcr";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<File>) => void) | null;
  postMessage: (result: BridgeOcrWorkerResult) => void;
};
const assetPath = new URL("/bridge-ocr/", self.location.origin).href;
let recognizer: Promise<TesseractWorker> | undefined;

function startRecognizer(): Promise<TesseractWorker> {
  return new Promise((resolve, reject) => {
    void createWorker(["kor", "eng"], OEM.LSTM_ONLY, {
      workerPath: assetPath + "worker.min.js",
      corePath: assetPath,
      langPath: assetPath,
      cachePath: "olivia-bridge-ocr-v7",
      workerBlobURL: false,
      errorHandler: reject,
    }).then(async (engine) => {
      await engine.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
      resolve(engine);
    }).catch(reject);
  });
}

async function preparePhoto(file: File) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("사진을 읽을 수 없습니다.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
  } finally {
    bitmap.close();
  }
}

scope.onmessage = async ({ data: file }) => {
  let engine: TesseractWorker;
  try {
    engine = await (recognizer ??= startRecognizer());
  } catch {
    scope.postMessage({ kind: "unavailable" });
    return;
  }
  try {
    const image = await preparePhoto(file);
    const { data } = await engine.recognize(image);
    scope.postMessage({ kind: "text", text: data.text });
  } catch {
    scope.postMessage({ kind: "unreadable" });
  }
};
