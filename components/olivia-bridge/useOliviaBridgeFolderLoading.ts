"use client";

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import type { OliviaBridgeFolderLoadingBindings } from "@/components/olivia-bridge/oliviaBridgeFolderLoadingTypes";
import { useOliviaBridgeLocalFolderLoading } from "@/components/olivia-bridge/useOliviaBridgeLocalFolderLoading";
import { useOliviaBridgeRemoteFolderLoading } from "@/components/olivia-bridge/useOliviaBridgeRemoteFolderLoading";
import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

export function useOliviaBridgeFolderLoading(
  bindings: OliviaBridgeFolderLoadingBindings,
  setLocalView: Dispatch<SetStateAction<BridgeLocalFolderView | null>>,
) {
  const loadGenerationRef = useRef(0);
  const getFolderLoadGeneration = useCallback(() => loadGenerationRef.current, []);
  const abortRef = useRef<AbortController | null>(null);
  const local = useOliviaBridgeLocalFolderLoading(bindings, loadGenerationRef, abortRef, setLocalView);
  const remote = useOliviaBridgeRemoteFolderLoading(bindings, loadGenerationRef);
  const loadRemoteDirectory = useCallback((selection: RemoteNasSelection) => {
    abortRef.current?.abort();
    setLocalView(null);
    return remote(selection);
  }, [remote, setLocalView]);
  useEffect(() => () => abortRef.current?.abort(), []);
  return { ...local, loadRemoteDirectory, getFolderLoadGeneration };
}
