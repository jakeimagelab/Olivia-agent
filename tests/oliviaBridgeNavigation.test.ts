import { describe, expect, it, vi } from "vitest";

import { bridgeFolderBreadcrumbs, bridgeFolderKey, bridgeLocalFolderEntry, bridgeRemoteFolderEntry, bridgeRemoteParentFolder, listBridgeFolderChildren, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import { bridgeGridNavigationTarget, type BridgeGridItem } from "@/lib/photo-bridge/gridNavigation";
import {
  bridgeRawMatchDefaultFolder,
  bridgeRawMatchFolderCandidates,
  queryBridgeFolderTrailPermission,
  requestBridgeFolderTrailPermission,
  type BridgeFolderTrailItem,
} from "@/lib/photo-bridge/recentFolder";
import type { RemoteNasFolderResult } from "@/lib/remote-nas/types";

function grid(columns: number, count: number): BridgeGridItem[] {
  return Array.from({ length: count }, (_, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      id: `photo-${index}`,
      left: column * 110,
      right: column * 110 + 100,
      top: row * 90,
      bottom: row * 90 + 80,
    };
  });
}

function folder(name: string, permission: "granted" | "prompt" | "denied" = "granted") {
  return {
    kind: "directory",
    name,
    queryPermission: vi.fn(async () => permission),
    requestPermission: vi.fn(async () => "granted" as const),
  } as unknown as FileSystemDirectoryHandle;
}

describe("Olivia Bridge grid keyboard navigation", () => {
  it("moves left and right to adjacent photos", () => {
    const items = grid(3, 6);
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-1", direction: "left" })).toBe("photo-0");
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-1", direction: "right" })).toBe("photo-2");
  });

  it("moves up and down in the nearest visual column", () => {
    const items = grid(3, 6);
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-1", direction: "down" })).toBe("photo-4");
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-4", direction: "up" })).toBe("photo-1");
  });

  it("uses the nearest available column in a short final row", () => {
    const items = grid(4, 6);
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-3", direction: "down" })).toBe("photo-5");
  });

  it("does not wrap at grid edges and starts on the first photo without focus", () => {
    const items = grid(3, 6);
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-1", direction: "up" })).toBe("photo-1");
    expect(bridgeGridNavigationTarget({ items, currentId: "photo-4", direction: "down" })).toBe("photo-4");
    expect(bridgeGridNavigationTarget({ items, currentId: null, direction: "down" })).toBe("photo-0");
  });
});

describe("Olivia Bridge remembered folders", () => {
  it("uses the direct parent as the RAW default only when the breadcrumb is known", () => {
    const root = folder("촬영본");
    const jpg = folder("JPG");
    const trail: BridgeFolderTrailItem[] = [{ name: root.name, handle: root }, { name: jpg.name, handle: jpg }];
    expect(bridgeRawMatchDefaultFolder(trail)).toBe(root);
    expect(bridgeRawMatchDefaultFolder([{ name: jpg.name, handle: jpg }])).toBeNull();
  });

  it("offers only the current folder and up to two known ancestors for RAW discovery", () => {
    const root = folder("2026-10-26_행사");
    const day = folder("촬영본");
    const jpg = folder("JPG");
    const scene = folder("Scene 1");
    const trail: BridgeFolderTrailItem[] = [root, day, jpg, scene].map((handle) => ({ name: handle.name, handle }));

    expect(bridgeRawMatchFolderCandidates(trail).map((item) => [item.name, item.distance])).toEqual([
      ["Scene 1", 0],
      ["JPG", 1],
      ["촬영본", 2],
    ]);
  });

  it("distinguishes automatic restore from permission-required restore", async () => {
    const granted = folder("촬영본", "granted");
    const prompt = folder("JPG", "prompt");
    expect(await queryBridgeFolderTrailPermission([{ name: granted.name, handle: granted }])).toBe("granted");
    expect(await queryBridgeFolderTrailPermission([{ name: prompt.name, handle: prompt }])).toBe("prompt");
  });

  it("requests permission from the saved root before restoring", async () => {
    const root = folder("촬영본", "granted");
    const trail = [{ name: root.name, handle: root }];
    expect(await requestBridgeFolderTrailPermission(trail)).toBe("granted");
    expect((root as any).requestPermission).toHaveBeenCalledWith({ mode: "readwrite" });
  });
});

describe("Olivia Bridge folder tree", () => {
  it("ascends remote roots one level at a time and stops at the selected storage root", () => {
    const eventPath = `root-2/${"행사".normalize("NFD")}`;
    const scene = bridgeRemoteFolderEntry({
      path: `${eventPath}/${"JPG전체/1. 리허설".normalize("NFD")}`,
      rootName: "PERSON_SELECT_ROOTS",
      displayPath: "Seagate/행사/JPG전체/1. 리허설",
    });
    const jpg = bridgeRemoteParentFolder(scene.selection)!;
    const event = bridgeRemoteParentFolder(jpg.selection)!;
    const storage = bridgeRemoteParentFolder(event.selection)!;

    expect(jpg.selection).toEqual({ rootName: "PERSON_SELECT_ROOTS", path: `${eventPath}/${"JPG전체".normalize("NFD")}`, displayPath: "Seagate/행사/JPG전체" });
    expect(event.selection).toMatchObject({ path: eventPath, displayPath: "Seagate/행사" });
    expect(storage.selection).toMatchObject({ path: "root-2", displayPath: "Seagate" });
    expect(bridgeRemoteParentFolder(storage.selection)).toBeNull();
    expect(bridgeFolderBreadcrumbs(storage, scene).map(({ name }) => name)).toEqual(["Seagate", "행사", "JPG전체", "1. 리허설"]);
  });

  it("keeps the normal NAS root name and stops before an empty worker path", () => {
    const selection = { rootName: "Workstation(M.2SSD)", path: "촬영/2026", displayPath: "촬영/2026" };
    const parent = bridgeRemoteParentFolder(selection)!;

    expect(parent.selection).toEqual({ ...selection, path: "촬영", displayPath: "촬영" });
    expect(bridgeRemoteParentFolder(parent.selection)).toBeNull();
    expect(bridgeRemoteParentFolder({ ...selection, path: "", displayPath: "" })).toBeNull();
  });

  it("builds parent navigation only within the selected NAS root without altering raw path segments", () => {
    const root = bridgeRemoteFolderEntry({ path: "root-1/행사".normalize("NFD"), rootName: "Workstation(M.2SSD)", displayPath: "root-1/행사" });
    const relative = "JPG전체/2. 본공연".normalize("NFD");
    const active = bridgeRemoteFolderEntry({ path: `${root.path}/${relative}`, rootName: "PERSON_SELECT_ROOTS", displayPath: "UGnasync/행사/JPG전체/2. 본공연" });
    const crumbs = bridgeFolderBreadcrumbs(root, active);

    expect(crumbs.map(({ name }) => name)).toEqual(["행사", "JPG전체", "2. 본공연"]);
    expect(crumbs[1]).toMatchObject({ path: `${root.path}/${relative.split("/")[0]}`, selection: { displayPath: "UGnasync/행사/JPG전체" } });
    expect(bridgeFolderBreadcrumbs(root, root)).toEqual([root]);
    expect(bridgeFolderBreadcrumbs(root, bridgeRemoteFolderEntry({ path: "root-1", rootName: "PERSON_SELECT_ROOTS", displayPath: "UGnasync" }))).toEqual([]);
  });

  it("separates local folder caches when two selected roots have the same name", () => {
    const roots = [folder("촬영본"), folder("촬영본")];
    const entries = roots.map((handle) => bridgeLocalFolderEntry([{ name: handle.name, handle }])!);
    expect(bridgeFolderKey(entries[0])).not.toBe(bridgeFolderKey(entries[1]));
    expect(bridgeFolderKey(entries[0])).toBe(bridgeFolderKey(bridgeLocalFolderEntry([{ name: roots[0].name, handle: roots[0] }])!));
  });

  it("lists local directories without reading photos and preserves the full trail through empty or camera folders", async () => {
    const empty = folder("빈 폴더");
    const camera = Object.assign(folder("100MSDCF"), { async *entries() { yield [empty.name, empty]; } });
    const jpg = Object.assign(folder("JPG전체"), { async *entries() { yield [camera.name, camera]; } });
    const root = Object.assign(folder("촬영본"), {
      async *entries() {
        yield [jpg.name, jpg];
        yield ["RAW", folder("RAW")];
        yield ["IMG.JPG", { kind: "file" }];
        yield [".hidden", folder(".hidden")];
      },
    });
    const entry: BridgeFolderTreeEntry = { kind: "local", name: root.name, path: root.name, trail: [{ name: root.name, handle: root }] };
    const signal = new AbortController().signal;

    const { folders } = await listBridgeFolderChildren(entry, signal);
    expect(folders.map(({ name }) => name)).toEqual(["JPG전체", "RAW"]);
    const firstLevel = await listBridgeFolderChildren(folders[0], signal);
    const nextLevel = await listBridgeFolderChildren(firstLevel.folders[0], signal);
    expect(nextLevel.folders[0]).toMatchObject({
      path: "촬영본/JPG전체/100MSDCF/빈 폴더",
      trail: [root, jpg, camera, empty].map((handle) => ({ name: handle.name, handle })),
    });
  });

  it("uses the storage label from the remote worker and retains the raw paths for navigation", async () => {
    const signal = new AbortController().signal;
    const parent = bridgeRemoteFolderEntry({ path: "root-2/프로젝트", rootName: "Workstation(M.2SSD)", displayPath: "root-2/프로젝트" });
    const rawName = "납품 폴더".normalize("NFD");
    const result: RemoteNasFolderResult = {
      rootName: "PERSON_SELECT_ROOTS", path: parent.path, displayPath: "Seagate/프로젝트",
      connection: { macStudio: "online", nas: "connected", source: "worker" }, readOnly: true,
      entries: [{
        kind: "directory", name: rawName, path: `${parent.path}/${rawName}`, displayName: "납품 폴더",
        displayPath: "Seagate/프로젝트/납품 폴더", sizeBytes: null, modifiedAt: null,
      }],
    };
    const listFolder = vi.fn(async () => result);
    const listing = await listBridgeFolderChildren(parent, signal, { listFolder, listRoot: vi.fn() });

    expect(listFolder).toHaveBeenCalledWith(parent.path, { foldersOnly: true, signal });
    expect(listing.displayPath).toBe("Seagate/프로젝트");
    expect(listing.folders[0]).toMatchObject({
      name: "납품 폴더", path: `${parent.path}/${rawName}`,
      selection: { rootName: "PERSON_SELECT_ROOTS", path: `${parent.path}/${rawName}`, displayPath: "Seagate/프로젝트/납품 폴더" },
    });
  });
});
