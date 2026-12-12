"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Modal from "@/components/ui/Modal";
import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import { BRIDGE_DROP_FROM_FRAME, bridgeDropError, readBridgeDrop, stageBridgeDrop, type BridgeDrop } from "@/lib/photo-bridge/bridgeDrop";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";

type DropRequest = { drop: BridgeDrop } | { error: string };

function insideDesktop() {
  return Boolean(document.querySelector("[data-olivia-desktop-root]"));
}

function unclaimedFileTransfer(event: DragEvent) {
  if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return null;
  if (event.target instanceof Element && event.target.closest('input[type="file"]')) return null;
  return event.dataTransfer;
}

async function isOliviaAdmin() {
  try {
    const response = await fetch("/api/auth/check", { cache: "no-store" });
    return response.ok && (await response.json()).authenticated === true;
  } catch {
    return false;
  }
}

export default function OliviaBridgeDrop() {
  const router = useRouter();
  const launchApp = useDesktopAppLauncher();
  const [request, setRequest] = useState<DropRequest | null>(null);
  const close = useCallback(() => setRequest(null), []);

  useEffect(() => {
    const top = window.top;
    if (!top) return;
    const embedded = top !== window;
    try {
      if (top.location.origin !== window.location.origin) return;
    } catch {
      return;
    }

    let revision = 0;
    let disposed = false;
    const receive = async (next: DropRequest, attempt: number) => {
      const desktop = insideDesktop();
      if (!desktop && !await isOliviaAdmin()) return;
      if (disposed || revision !== attempt) return;
      if ("drop" in next && desktop && useOliviaDesktopStore.getState().activeWindowId === "olivia-bridge") {
        setRequest(null);
        stageBridgeDrop(next.drop);
      } else {
        setRequest(next);
      }
    };
    const deliver = (next: DropRequest, attempt: number) => {
      if (disposed || revision !== attempt) return;
      if (embedded) {
        // A legacy app runs in its own document. Clone the handles into the desktop before it closes.
        top.postMessage({ type: BRIDGE_DROP_FROM_FRAME, request: next }, window.location.origin);
      } else {
        void receive(next, attempt);
      }
    };
    const onDragOver = (event: DragEvent) => {
      const transfer = unclaimedFileTransfer(event);
      if (!transfer) return;
      event.preventDefault();
      transfer.dropEffect = "copy";
    };
    const onDrop = (event: DragEvent) => {
      const transfer = unclaimedFileTransfer(event);
      if (!transfer) return;
      event.preventDefault();
      const attempt = ++revision;
      void readBridgeDrop(transfer).then((drop) => {
        if (drop) deliver({ drop }, attempt);
      }).catch((error: unknown) => deliver({ error: bridgeDropError(error) }, attempt));
    };
    const onFrameDrop = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.data?.type !== BRIDGE_DROP_FROM_FRAME || !event.data.request) return;
      const isAppFrame = Array.from(document.querySelectorAll("iframe")).some((frame) => frame.contentWindow === event.source);
      if (isAppFrame) void receive(event.data.request as DropRequest, ++revision);
    };

    // Let an upload field or photo tool that explicitly accepts the drop handle it first.
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    if (!embedded) window.addEventListener("message", onFrameDrop);
    return () => {
      disposed = true;
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("message", onFrameDrop);
    };
  }, []);

  if (!request) return null;
  const drop = "drop" in request ? request.drop : null;
  const description = "error" in request ? request.error : request.drop.kind === "folders"
    ? `‘${request.drop.directories[0].name.normalize("NFC")}’ 폴더를 브릿지에서 엽니다.`
    : `‘${request.drop.file.name.normalize("NFC")}’이 있는 폴더를 브릿지에서 엽니다.`;
  const openBridge = () => {
    if (!drop) return;
    close();
    stageBridgeDrop(drop);
    if (insideDesktop()) launchApp("/olivia-bridge");
    else router.push("/olivia-bridge");
  };

  return <Modal open onClose={close} title={drop ? "브릿지로 이동할까요?" : "브릿지에서 열 수 없습니다"} width={420}>
    <div onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    }}>
      <p style={{ margin: 0, fontSize: 13, color: "var(--muted)", overflowWrap: "anywhere" }}>{description}</p>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
        <button type="button" className="pc-btn pc-btn--secondary" autoFocus onClick={close}>{drop ? "취소" : "닫기"}</button>
        {drop ? <button type="button" className="pc-btn pc-btn--orange" onClick={openBridge}>브릿지로 이동</button> : null}
      </div>
    </div>
  </Modal>;
}
