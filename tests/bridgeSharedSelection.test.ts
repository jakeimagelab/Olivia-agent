import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { GET, PUT } from "@/app/api/bridge/selections/route";
import {
  nasBridgeSelectionKey,
  projectBridgeSelectionSnapshot,
  restoreBridgeSelectionSnapshot,
} from "@/lib/photo-bridge/sharedSelection";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => ({ rpc }) }));

const paths = [
  { id: "root", path: "R5K05250.JPG" },
  { id: "nested", path: "카메라/R5K05250.JPG" },
  { id: "other", path: "R5K05499.JPG" },
];
const draft = projectBridgeSelectionSnapshot({
  folder: { folder_key: "nas:root-1/촬영", nas_path: "root-1/촬영", local_label: "촬영", client_id: null, workflow_run_id: null },
  paths,
  source: "both",
  manual: new Set(["root"]),
  removed: new Set(),
  excluded: new Set(["other"]),
  ratings: { root: 5, nested: 4, other: 5 },
  colors: {},
  ratingEdits: { nested: 0 },
  oliviaRatings: { root: 5 },
  oliviaColors: {},
  adobeRatings: { nested: 4, other: 5 },
  adobeColors: {},
  criteria: { rating: 5, color: null, view: "starred" },
});
const { folder_key: key, ...snapshot } = { ...draft, updated_at: new Date().toISOString() };
const url = `https://olivia.example/api/bridge/selections?folderKey=${encodeURIComponent(key.normalize("NFD"))}`;
const admin = { cookie: "pc_admin_session=active" };

describe("shared Bridge selections", () => {
  it("preserves the exact JPG path and selection source across folders with repeated filenames", () => {
    expect(nasBridgeSelectionKey("root-1/촬영".normalize("NFD"))).toBe(key);
    expect(snapshot.selected_files).toEqual(["R5K05250.JPG"]);
    const restored = restoreBridgeSelectionSnapshot({ ...snapshot, folder_key: key }, [
      { id: "root-reopened", path: paths[0].path },
      { id: "nested-reopened", path: paths[1].path },
    ]);
    expect([...restored.manual]).toEqual(["root-reopened"]);
    expect(restored.adobeRatings).toEqual({ "nested-reopened": 4 });
    expect(restored.ratingEdits).toEqual({ "nested-reopened": 0 });
  });

  it("requires an admin session for both reads and writes", async () => {
    expect((await GET(new NextRequest(url))).status).toBe(401);
    expect((await PUT(new NextRequest(url, { method: "PUT" }))).status).toBe(401);
  });

  it("normalizes the key and saves a validated path-based snapshot", async () => {
    rpc.mockReturnValueOnce({ maybeSingle: async () => ({ data: { ...snapshot, folder_key: key, id: "db-id" } }) });
    const response = await PUT(new NextRequest(url, { method: "PUT", headers: admin, body: JSON.stringify(snapshot) }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(rpc).toHaveBeenLastCalledWith("save_bridge_selection", { snapshot: { ...snapshot, folder_key: key } });
    expect((await response.json()).selection.id).toBe("db-id");
  });

  it("rejects a different NAS folder and unsafe paths", async () => {
    for (const delta of [{ nas_path: "root-1/다른촬영" }, { selected_files: ["../R5K05250.JPG"] }]) {
      const request = new NextRequest(url, { method: "PUT", headers: admin, body: JSON.stringify({ ...snapshot, ...delta }) });
      expect((await PUT(request)).status).toBe(400);
    }
  });
});
