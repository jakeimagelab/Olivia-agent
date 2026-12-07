"use client";

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type { OliviaBridgeCaptureMetadataState } from "@/components/olivia-bridge/OliviaBridgeBrowserPanel";
import {
  readBridgeCaptureMetadata,
  type BridgeFolderScan,
  type BridgeJpgSortMode,
} from "@/lib/photo-bridge/bridgeFiles";

import { loadRemoteBridgeThumbnails } from "@/lib/photo-bridge/remoteThumbnails";

type UseOliviaBridgeCaptureMetadataOptions = {
  jpgSortMode: BridgeJpgSortMode;
  remotePath?: string;
  scanStatus: "idle" | "restoring" | "loading" | "ready" | "error";
  scan: BridgeFolderScan;
  setScan: Dispatch<SetStateAction<BridgeFolderScan>>;
};

export function useOliviaBridgeCaptureMetadata({
  jpgSortMode,
  remotePath,
  scanStatus,
  scan,
  setScan,
}: UseOliviaBridgeCaptureMetadataOptions) {
  const generationRef = useRef(0);
  const files = useRef(scan.jpgs);
  useEffect(() => { files.current = scan.jpgs; }, [scan.jpgs]);
  const listing = scan.jpgs.map((photo) => photo.id).join("\n");
  const [state, setState] = useState<OliviaBridgeCaptureMetadataState>({
    status: "idle",
    completed: 0,
    total: 0,
    fallbackCount: 0,
  });

  useEffect(() => {
    const generation = ++generationRef.current;
    const jpgs = files.current;
    if (jpgSortMode !== "capture" || scanStatus !== "ready" || !jpgs.length) {
      setState({ status: "idle", completed: 0, total: jpgs.length, fallbackCount: 0 });
      return;
    }

    const complete = (found: readonly (typeof jpgs)[number][]) => setState({
      status: "ready", completed: found.length, total: found.length,
      fallbackCount: found.filter((photo) => photo.timestampSource === "mtime").length,
    });
    if (jpgs.every((photo) => photo.captureTimestamp !== undefined && photo.timestampSource)) {
      complete(jpgs);
      return;
    }

    const controller = new AbortController();
    setState({ status: "loading", completed: 0, total: jpgs.length, fallbackCount: 0 });
    const onProgress = (completed: number, total: number) => {
      if (generation === generationRef.current) setState((current) => ({ ...current, status: "loading", completed, total }));
    };
    const read = async () => {
      if (!remotePath) return readBridgeCaptureMetadata(jpgs, { signal: controller.signal, onProgress });
      const response = await loadRemoteBridgeThumbnails(remotePath, {
        bridgeMode: "capture", signal: controller.signal, onPage: (page) => onProgress(page.received, page.total),
      });
      const byPath = new Map(response.thumbs.map((photo) => [photo.relativePath, photo]));
      return jpgs.map((photo) => {
        const entry = byPath.get(photo.relativePath);
        return { ...photo, captureTimestamp: entry?.captureTimestamp ?? photo.lastModified, timestampSource: entry?.timestampSource ?? "mtime" as const };
      });
    };
    void read().then((captured) => {
      if (controller.signal.aborted || generation !== generationRef.current) return;
      setScan((current) => {
        if (current.jpgs.length !== jpgs.length || current.jpgs.some((photo, index) => photo.id !== jpgs[index]?.id)) return current;
        return { ...current, jpgs: current.jpgs.map((photo, index) => ({
          ...photo, captureTimestamp: captured[index].captureTimestamp, timestampSource: captured[index].timestampSource,
        })) };
      });
      complete(captured);
    }).catch((error: unknown) => {
      if (controller.signal.aborted || generation !== generationRef.current) return;
      console.error("[olivia-bridge] Failed to read capture metadata", error);
      setState({ status: "error", completed: 0, total: jpgs.length, fallbackCount: 0 });
    });

    return () => controller.abort();
  }, [jpgSortMode, listing, remotePath, scanStatus, setScan]);

  return state;
}
