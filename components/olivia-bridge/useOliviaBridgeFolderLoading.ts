"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { OliviaBridgeFolderLoadingBindings } from "@/components/olivia-bridge/oliviaBridgeFolderLoadingTypes";
import { useOliviaBridgeLocalFolderLoading } from "@/components/olivia-bridge/useOliviaBridgeLocalFolderLoading";
import { useOliviaBridgeRemoteFolderLoading } from "@/components/olivia-bridge/useOliviaBridgeRemoteFolderLoading";
import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

export function useOliviaBridgeFolderLoading(
  bindings: Omit<OliviaBridgeFolderLoadingBindings, "setAwaitingFolderScan">,
  setLocalView: Dispatch<SetStateAction<BridgeLocalFolderView | null>>,
) {
  const loadGenerationRef = useRef(0);
  const getFolderLoadGeneration = useCallback(() => loadGenerationRef.current, []);
  const abortRef = useRef<AbortController | null>(null);
  const retryRef = useRef<(() => Promise<void>) | null>(null);
  const [awaitingFolderScan, setAwaitingFolderScan] = useState(false);
  const scopedBindings = { ...bindings, setAwaitingFolderScan };
  const local = useOliviaBridgeLocalFolderLoading(scopedBindings, loadGenerationRef, abortRef, retryRef, setLocalView);
  const remote = useOliviaBridgeRemoteFolderLoading(scopedBindings, loadGenerationRef, abortRef, retryRef);
  const loadRemoteDirectory = useCallback((selection: RemoteNasSelection, onActivate?: () => void) => {
    return remote(selection, () => {
      setLocalView(null);
      onActivate?.();
    });
  }, [remote, setLocalView]);
  const retryFolderLoad = useCallback(() => { void retryRef.current?.(); }, []);
  useEffect(() => () => abortRef.current?.abort(), []);
  return { ...local, loadRemoteDirectory, getFolderLoadGeneration, retryFolderLoad, awaitingFolderScan };
}
