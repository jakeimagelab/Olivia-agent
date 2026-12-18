import { createPersonSelectDerivatives } from "./localImageDerivatives";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    self.postMessage(await createPersonSelectDerivatives(data));
  } catch {
    self.postMessage(null);
  }
};
