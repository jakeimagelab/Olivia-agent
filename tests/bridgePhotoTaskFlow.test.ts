import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseBridgePhotoTask, parseOpenJpgCommand } from "@/lib/olivia/capabilities/photoTaskKeywords";
import type { BridgePhotoTask } from "@/lib/photo-bridge/chatPhotoTask";
import { interpretBridgePhotoTurn } from "@/lib/olivia/v2/stream/bridgePhotoInterpretation";
import * as remoteRatings from "@/lib/photo-bridge/remoteRatings";
import { findNamedBridgePhotoFolders, matchBridgePhotoFolders, type BridgePhotoFolder } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFolders";
import { bridgeWholeFolderConfirmation, prepareBridgePhotoTurn } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFlow";
import { handleBridgePhotoTurn } from "@/lib/olivia/v2/stream/bridgePhotoTurn";
import type { OliviaContextSnapshot, OliviaStreamEvent } from "@/lib/olivia/v2/types";
import { NAS_DISCONNECTED_MESSAGE } from "@/lib/remote-jobs/nasRoot";
import { HERMES_OFFLINE_NOTICE } from "@/lib/hermes/fallback";
import { bridgeChatFilterPaths } from "@/lib/photo-bridge/chatPhotoScope";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";

const paths = ["A.JPG", "B.JPG", "C.JPG"];
const original: BridgeSelectionRow = {
  id: "saved", folder_key: "nas:root-2/Projects/2026/1201_벨라비타", nas_path: "root-2/Projects/2026/1201_벨라비타",
  local_label: "1201_벨라비타", client_id: null, workflow_run_id: null, updated_at: "2026-12-01T00:00:00Z", source: "adobe",
  selected_files: [paths[0]], ratings: { [paths[0]]: 5, [paths[1]]: 4, [paths[2]]: 5 }, color_labels: { [paths[0]]: 6, [paths[1]]: 6, [paths[2]]: 6 }, excluded: [paths[2]],
  selection_state: { fileCount: 3, manual: [], removed: [], oliviaRatings: {}, ratingEdits: {}, oliviaColors: {},
    adobeRatings: { [paths[0]]: 5, [paths[1]]: 4, [paths[2]]: 5 }, adobeColors: {},
    criteria: { view: "all", rating: 5, color: null }, selectedSizes: { "A.JPG": 3500, "B.JPG": 4200 },
  },
};

const nasFolder = (label: string, year: number, suffix = ""): BridgePhotoFolder => ({
  label, key: `nas:root-2/Projects/${year}/${label}${suffix}`, nasPath: `root-2/Projects/${year}/${label}${suffix}`,
});
const namedRequest = (folder: string): BridgePhotoTask => ({ task: "raw-match", folder, filter: { mode: "selection" }, options: {} });

describe("Bridge photo chat target resolution", () => {
  const photoTool: NonNullable<OliviaContextSnapshot["photoTool"]> = {
    windowId: "photo-tool:jpg-prep", sessionId: "1de124a0-1d2f-4fc2-8362-405e569b98ba",
    tool: "jpg-prep", folderKey: "local:2db98470-f09a-43e0-a091-3367bb64a2b5/김대식", label: "김대식",
  };
  const context: OliviaContextSnapshot = {
    recentActions: [], revision: 0, photoTool,
    bridgeSelection: { folderKey: original.folder_key, source: "adobe", selectedCount: 1 },
  };

  it("previews the open tool folder without searching catalogs or opening a new window", async () => {
    const from = vi.fn();
    const reply = "로우파일과 JPG 분리해줘";
    const turn = await prepareBridgePhotoTurn({ db: { from } as unknown as SupabaseClient, context, request: parseBridgePhotoTask(reply), reply });
    expect(turn?.message).toBe("“김대식” 폴더의 JPG 정리 미리보기를 요청했어요.");
    await expect(turn?.start?.()).resolves.toEqual({
      action: { type: "OPEN_PHOTO_TOOL_COMMAND", target: photoTool, command: "preview" },
    });
    expect(from).not.toHaveBeenCalled();
  });

  it("uses the existing window for the explicit run command and does not resolve other folders", async () => {
    const from = vi.fn();
    const reply = "JPG정리 실행";
    const turn = await prepareBridgePhotoTurn({ db: { from } as unknown as SupabaseClient, context, request: parseOpenJpgCommand(reply), reply });
    await expect(turn?.start?.()).resolves.toMatchObject({
      action: { type: "OPEN_PHOTO_TOOL_COMMAND", target: photoTool, command: "run", task: { folderKey: photoTool.folderKey } },
      job: { kind: "local", task: "jpg-prep" },
    });
    expect(from).not.toHaveBeenCalled();
  });

  it("runs an answered card only once, even when it is pressed again", async () => {
    const from = vi.fn();
    const db = { from } as unknown as SupabaseClient;
    const cardId = "5f0c1a52-6f0e-4d3e-9a39-0d8f1c2b7a10";
    const card = { id: cardId, expiresAt: Date.now() + 60_000, tasks: [{ task: "jpg-prep" as const, filter: { mode: "all" as const }, options: {} }],
      decision: { whole: false, prepare: false }, prompt: { kind: "multiple" as const } };
    const press = (previous: typeof card | Omit<typeof card, "prompt"> & { prompt: undefined }, claimed: boolean, choice: number) => prepareBridgePhotoTurn({
      db, context, previous, reply: `사진 작업 선택 ${cardId} ${choice}`, claim: async () => claimed });

    expect((await press(card, true, 1))?.start).toBeTypeOf("function");
    // 다른 창에서 먼저 답해 서버가 카드를 이미 거둔 경우.
    for (const choice of [0, 1]) {
      const again = await press(card, false, choice);
      expect(again).toMatchObject({ message: expect.stringContaining("이미 처리한"), retainPrevious: true });
      expect(again?.start).toBeUndefined();
    }
    const running = { ...card, prompt: undefined };
    for (const choice of [0, 1]) expect(await press(running, true, choice)).toEqual({ message: "이미 답한 카드예요. 다시 하려면 채팅으로 요청해 주세요.", retainPrevious: true });
  });

  it("rejects the old run request after the JPG tool is closed", async () => {
    const from = vi.fn();
    const reply = "JPG정리 실행";
    const turn = await prepareBridgePhotoTurn({ db: { from } as unknown as SupabaseClient, context: { ...context, photoTool: undefined },
      request: parseOpenJpgCommand(reply), reply });
    expect(turn?.start).toBeUndefined();
    expect(from).not.toHaveBeenCalled();
  });

  it.each(["classification", "classification-review"] as const)(
    "uses every JPG for %s when just one photo has a star",
    async (task) => {
      const localKey = photoTool.folderKey + "/JPG전체";
      const row: BridgeSelectionRow = {
        ...original, folder_key: localKey, local_label: "김대식 / JPG전체", nas_path: null,
        ratings: { "A.JPG": 5 }, selected_files: ["A.JPG"], color_labels: {}, excluded: [],
      };
      const query = { eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
      const db = { from: () => ({ select: () => query }) } as unknown as SupabaseClient;
      const turn = await prepareBridgePhotoTurn({
        db, reply: "별점 5점 사진 분류",
        context: {
          ...context,
          photoTool: { ...photoTool, folderKey: localKey, localKey },
          bridgeSelection: { folderKey: localKey, source: "adobe", selectedCount: 1, syncPending: true },
        },
        request: { kind: "execute", tasks: [{ task, filter: { mode: "selection", rating: { value: 5, atLeast: false } }, options: {} }] },
      });
      expect(turn?.message).toContain("폴더 전체 3장");
      const started = await turn?.start?.();
      expect(started?.action).toMatchObject({
        type: "OPEN_FEATURE",
        bridgeChatTask: { filter: { mode: "all" }, count: 3, selectedPaths: undefined },
      });
      if (task === "classification") expect(started?.action).toMatchObject({ href: expect.stringContaining("whole=1") });
    },
  );

  it("prefers a named project to the open tool and Bridge folders", async () => {
    const name = "1201 벨라비타 jpg 분리";
    // Use a local saved path so this assertion does not read the NAS for inventory.
    const local = { ...original, folder_key: "local:766b7bb4-b82b-43f3-b86a-cb0b84b671d9/1201_벨라비타", nas_path: null };
    const catalog = { order: () => catalog, range: async () => ({ data: [local], error: null }),
      eq: () => catalog, maybeSingle: async () => ({ data: local, error: null }) };
    const db = { from: () => ({ select: () => catalog }) } as unknown as SupabaseClient;
    const turn = await prepareBridgePhotoTurn({ db, context, request: { kind: "execute", tasks: [{ task: "jpg-prep", folder: "1201 벨라비타", filter: { mode: "all" }, options: {} }] }, reply: name });
    expect(turn?.message).toContain("1201_벨라비타");
    const started = await turn?.start?.();
    expect(started?.action).toMatchObject({ type: "OPEN_FEATURE", bridgeChatTask: { folderKey: local.folder_key } });
  });

  it("still previews locally during an outage and reports it with no direct Claude call", async () => {
    vi.stubEnv("HERMES_BASE_URL", "https://hermes.example.test");
    vi.stubEnv("HERMES_API_SECRET", "test-secret");
    vi.stubEnv("ANTHROPIC_API_KEY", "test-legacy");
    const fetcher = vi.fn(async () => { throw new Error("Hermes unavailable"); });
    vi.stubGlobal("fetch", fetcher);
    try {
      const send = vi.fn<(event: OliviaStreamEvent) => void>();
      const save = vi.fn();
      const reply = "raw랑 jpg 나눠줘";
      const { request, engine, fallbackNotice } = await interpretBridgePhotoTurn({ message: reply, context, recent: { recentFolders: [] } });
      expect(engine).toBe("rules");
      await expect(handleBridgePhotoTurn({ db: {} as SupabaseClient, context, metadata: {}, reply,
        request, fallbackNotice, ownerId: "owner", conversationId: "conversation", messageId: "message", send, save })).resolves.toBe(true);
      expect(send).toHaveBeenCalledWith({ type: "ui_action", action: { type: "OPEN_PHOTO_TOOL_COMMAND", target: photoTool, command: "preview" } });
      expect(save.mock.calls[0][0]).toContain(HERMES_OFFLINE_NOTICE);
      expect(fetcher.mock.calls).toHaveLength(2);
      expect(fetcher).toHaveBeenCalledWith("https://hermes.example.test/olivia/quote-reader", expect.anything());
      expect(fetcher).toHaveBeenCalledWith("https://hermes.example.test/health", expect.anything());
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it("answers right away on the phone when the NAS is off, without preparing any work", async () => {
    const worker = { last_seen_at: new Date().toISOString(), nas_connected: false };
    const from = vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: worker, error: null }) }) }) }));
    const save = vi.fn();
    await handleBridgePhotoTurn({ db: { from } as unknown as SupabaseClient, context, metadata: {}, reply: "벨라비타 RAW 매칭해줘", request: { kind: "execute", tasks: [namedRequest("벨라비타")] },
      ownerId: "owner", conversationId: "conversation", messageId: "message", send: vi.fn(), save, stopWithoutNas: true });
    expect(save.mock.calls[0][0]).toContain(NAS_DISCONNECTED_MESSAGE);
    expect(from.mock.calls).toEqual([["remote_workers"]]);
  });

  it("returns no candidates when all three catalogs miss", async () => {
    const sources = { saved: vi.fn(async () => []), nas: vi.fn(async () => []), linked: vi.fn(async () => []) };
    expect(await findNamedBridgePhotoFolders(namedRequest("없는 촬영"), sources)).toEqual([]);
    expect(sources.linked).toHaveBeenCalledOnce();
  });

  it("matches a single saved project across whitespace, punctuation and Unicode, preferring JPG전체", async () => {
    const root = nasFolder("1201_벨라비타(졸업공연)", 2026);
    const jpg = nasFolder(root.label.normalize("NFD"), 2026, "/JPG전체");
    const sources = { saved: vi.fn(async () => [root, jpg]), nas: vi.fn(async () => []), linked: vi.fn(async () => []) };
    const result = await findNamedBridgePhotoFolders(namedRequest("1201 벨라비타 졸업공연"), sources);
    expect(result).toEqual([jpg]);
    expect(sources.nas).not.toHaveBeenCalled();
  });

  it("keeps two similarly named shoots as separate candidates", async () => {
    const albums = [nasFolder("1201_벨라비타", 2026), nasFolder("1201_벨라비타", 2025)];
    const sources = { saved: async () => [], nas: async () => albums, linked: vi.fn(async () => []) };
    expect(await findNamedBridgePhotoFolders(namedRequest("1201 벨라비타"), sources)).toEqual(albums);
    expect(sources.linked).not.toHaveBeenCalled();
  });

  it("finds a linked shoot by its workflow client name", async () => {
    const linked = { ...nasFolder("1201 계약촬영", 2026), searchNames: ["서울온안과"] };
    expect(matchBridgePhotoFolders("서울온안과", [linked], "resize")).toEqual([linked]);
  });

  it("builds an exact, read-only photo scope from star and color filters", () => {
    expect(bridgeChatFilterPaths({ mode: "auto", rating: { value: 4, atLeast: false }, color: "red" }, original)).toEqual(["B.JPG"]);
    expect(bridgeChatFilterPaths({ mode: "auto", rating: { value: 4, atLeast: true }, color: "red" }, original)).toEqual(["A.JPG", "B.JPG"]);
    expect(bridgeChatFilterPaths({ mode: "selection", rating: { value: 4, atLeast: true } }, original)).toEqual(["A.JPG"]);
    expect(bridgeChatFilterPaths({ mode: "auto", color: "purple" }, original, { ratings: {}, colors: {}, purple: new Set(["B.JPG"]) })).toEqual(["B.JPG"]);
    expect(original.selected_files).toEqual(["A.JPG"]);
  });

  it("checks implicit folder expansion and the actual 500-photo threshold", () => {
    expect(bridgeWholeFolderConfirmation({ whole: true, count: 499, implicitWhole: false }, "resize")).toBe(false);
    expect(bridgeWholeFolderConfirmation({ whole: true, count: 500, implicitWhole: false }, "raw-match")).toBe(true);
    expect(bridgeWholeFolderConfirmation({ whole: true, count: 17, implicitWhole: true }, "tcut")).toBe(true);
    expect(bridgeWholeFolderConfirmation({ whole: false, count: 550, implicitWhole: false }, "resize")).toBe(false);
  });

  it("returns instructions, cancellation, and sequence confirmation without using the database", async () => {
    const from = vi.fn();
    const db = { from } as unknown as SupabaseClient;
    const context = { recentActions: [], revision: 0 };
    for (const reply of ["RAW 매칭 어떻게 해?", "리사이즈 하지마", "리사이즈하고 이름 바꿔"]) {
      const turn = await prepareBridgePhotoTurn({ db, context, request: parseBridgePhotoTask(reply), reply });
      expect(turn).toBeDefined();
      expect(turn?.start).toBeUndefined();
      if (reply.includes("하고")) expect(turn?.choices?.[0].label).toBe("이 순서로 진행");
    }
    expect(from).not.toHaveBeenCalled();
  });

  it("rereads Adobe metadata and opens the same RAW work window with only the exact filtered JPGs", async () => {
    const ratings = vi.spyOn(remoteRatings, "loadRemoteBridgeRatings").mockResolvedValueOnce({
      folder: original.nas_path!, scanned: 3, jpgOnly: true,
      ratings: paths.map((path, index) => ({ key: path, name: path, relativePath: path, rating: [5, 4, 5][index], colorLabel: null })),
    });
    const insert = vi.fn(() => ({
      select: () => ({ single: async () => ({ data: { id: "raw-copy", status: "QUEUED" } }) }),
    }));
    const db = {
      from(table: string) {
        if (table === "bridge_selections") {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: original }) }) }) };
        }
        const active = { eq: () => active, in: () => active, limit: () => active, maybeSingle: async () => ({ data: null }) };
        return { select: () => active, insert };
      },
    } as unknown as SupabaseClient;
    const reply = "별4짜리 원본 복사해줘";
    const turn = await prepareBridgePhotoTurn({
      db, context: { revision: 0, recentActions: [], bridgeSelection: {
        folderKey: original.folder_key, selectionId: original.id, source: "adobe", selectedCount: 1,
      } }, request: parseBridgePhotoTask(reply), reply,
    });
    expect(turn?.message).toContain("어도비 ★4 1장");
    expect(turn?.message).toContain("RAW 찾을 폴더를 선택해 주세요");
    expect(turn?.message).not.toContain("시작");
    expect(ratings).toHaveBeenCalledWith(original.nas_path, expect.objectContaining({ jpgOnly: true }));
    ratings.mockRestore();
    expect(insert).not.toHaveBeenCalled();
    await expect(turn?.start?.()).resolves.toMatchObject({
      job: { task: "raw-match", count: 1, kind: "local" },
      action: { type: "OPEN_FEATURE", href: expect.stringContaining("/photo-tools/raw-match?"), bridgeChatTask: {
        selectedPaths: ["B.JPG"], sizes: {},
      } },
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("uses the existing classifier with a narrowing option and the existing XMP worker for JPG paths", () => {
    const job = { id: "test", action: "PHOTO_SORT", payload: { source_folder: "1201_벨라비타/JPG전체", only: "프로필", bridge_photo_paths: ["A.JPG"] } } as Parameters<typeof createRunnerInvocation>[0];
    const sort = createRunnerInvocation(job, "/repo");
    expect(sort?.args).toEqual(expect.arrayContaining(["--only", "프로필"]));
    expect(sort?.stdin).toBe('["A.JPG"]');
    const ratings = createRunnerInvocation({ ...job, action: "PHOTO_XMP_RATINGS", payload: { remote_path: "1201_벨라비타/JPG전체", bridge_jpg_only: true } }, "/repo");
    expect(ratings?.args).toContain("--bridge-jpg-only");
  });
});
