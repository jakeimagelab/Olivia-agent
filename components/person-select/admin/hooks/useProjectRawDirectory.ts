"use client";

import { useEffect, useState } from "react";

import type { RawSearchDirectory } from "@/lib/photo-bridge/browserRawSearchFolder";
import { resolvePersonSelectRawMatchPathPlan } from "@/lib/person-select/rawMatch";
import { createPersonSelectRemoteDataSource, createRemoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import { BRIDGE_RAW_STORAGE_ROOT } from "@/lib/selectMatch/bridgeRawCopyTypes";

const TARGET_WORKER = "jake-macstudio-01";
const known = new Map<string, RawSearchDirectory>();

/** 사진프로젝트 폴더(root-0/촬영)를 RAW 매칭이 쓰는 Mac Studio 실제 경로로 바꾼다. */
export function projectRawDirectory(
  shootingPath: string,
  projectRoots: readonly { path: string; displayName?: string }[],
  storageRoots: readonly { name: string; workerPath?: string }[],
): RawSearchDirectory | null {
  const [rootPath, ...folders] = shootingPath.split("/").filter(Boolean);
  const label = projectRoots.find((root) => root.path === rootPath)?.displayName?.normalize("NFC");
  const matches = storageRoots.filter((root) => label && root.workerPath && root.name.normalize("NFC") === label);
  // 같은 이름의 저장소가 둘이면 어느 쪽인지 알 수 없으니 직접 고르게 한다.
  if (!folders.length || matches.length !== 1) return null;
  return {
    sourceKind: "nas",
    path: [matches[0].workerPath, ...folders].join("/"),
    label: [label, ...folders].join("/").normalize("NFC"),
  };
}

/** 프로젝트에 연결된 촬영 폴더를 RAW 찾는 위치로 미리 채운다. 못 찾으면 직접 고르면 된다. */
export function useProjectRawDirectory(sourcePath: string | null) {
  const shootingPath = resolvePersonSelectRawMatchPathPlan(sourcePath ?? "").shootingPath;
  const [resolved, setResolved] = useState<{ path: string; directory: RawSearchDirectory | null } | null>(null);
  useEffect(() => {
    if (!shootingPath || known.has(shootingPath)) return;
    const controller = new AbortController();
    const options = { foldersOnly: true, signal: controller.signal };
    void Promise.all([
      createPersonSelectRemoteDataSource({ targetWorker: TARGET_WORKER }).listRoot(options),
      createRemoteWorkerNasDataSource({ targetWorker: TARGET_WORKER, rootName: BRIDGE_RAW_STORAGE_ROOT, rawSearchFolders: true }).listRoot(options),
    ]).then(([projectRoots, storageRoots]) => {
      const directory = projectRawDirectory(shootingPath, projectRoots.entries, storageRoots.entries);
      if (directory) known.set(shootingPath, directory);
      if (!controller.signal.aborted) setResolved({ path: shootingPath, directory });
    }).catch(() => {
      if (!controller.signal.aborted) setResolved({ path: shootingPath, directory: null });
    });
    return () => controller.abort();
  }, [shootingPath]);
  const directory = known.get(shootingPath) ?? (resolved?.path === shootingPath ? resolved.directory : undefined);
  return { directory: directory ?? undefined, resolving: Boolean(shootingPath) && directory === undefined };
}
