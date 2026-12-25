/** 되돌릴 수 없는 일(승인·발송)을 이만큼 붙잡아 두고, 그 사이 [되돌리기]를 누르면 보내지 않는다. */
export const HOLD_MS = 5_000;

type Held = { send: () => void };
const held = new Set<Held>();
let listening = false;

/** 화면을 닫거나 다른 앱으로 넘어가면 기다리지 않고 바로 보낸다. */
export function flushHeldActions() {
  for (const item of [...held]) item.send();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("pagehide", flushHeldActions);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushHeldActions(); });
}

export type HeldAction = {
  /** 아직 보내지 않았으면 취소하고 true. 이미 보냈으면 false. */
  cancel: () => boolean;
  finished: Promise<"sent" | "canceled">;
};

/** run은 한 번만 실행된다. 실패하면 finished가 그 오류로 끝난다. */
export function holdAction(run: () => Promise<unknown>, delay = HOLD_MS): HeldAction {
  listen();
  let settle!: { resolve: (value: "sent" | "canceled") => void; reject: (error: unknown) => void };
  const finished = new Promise<"sent" | "canceled">((resolve, reject) => { settle = { resolve, reject }; });
  const item: Held = {
    send: () => {
      if (!held.delete(item)) return;
      clearTimeout(timer);
      run().then(() => settle.resolve("sent"), settle.reject);
    },
  };
  held.add(item);
  const timer = setTimeout(item.send, delay);
  return {
    finished,
    cancel: () => {
      if (!held.delete(item)) return false;
      clearTimeout(timer);
      settle.resolve("canceled");
      return true;
    },
  };
}
