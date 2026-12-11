import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const output = new URL("../public/bridge-ocr/", import.meta.url);
const assets = [
  ["tesseract.js/dist/worker.min.js", "worker.min.js"],
  ["tesseract.js/dist/worker.min.js.LICENSE.txt", "worker.min.js.LICENSE.txt"],
  ["tesseract.js/LICENSE.md", "tesseract-LICENSE.txt"],
  ["tesseract.js-core/LICENSE", "core-LICENSE.txt"],
  ...["", "simd-", "relaxedsimd-"].map((variant) => {
    const file = "tesseract-core-" + variant + "lstm.wasm.js";
    return ["tesseract.js-core/" + file, file];
  }),
  ...["kor", "eng"].map((language) => {
    const file = language + ".traineddata.gz";
    return ["@tesseract.js-data/" + language + "/4.0.0_best_int/" + file, file];
  }),
];

await mkdir(output, { recursive: true });
await Promise.all(assets.map(([source, name]) => copyFile(require.resolve(source), new URL(name, output))));
