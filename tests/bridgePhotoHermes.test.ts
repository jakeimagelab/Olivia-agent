import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { interpretBridgePhotoTurn } from "@/lib/olivia/v2/stream/bridgePhotoInterpretation";
import { prepareBridgePhotoTurn } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFlow";
import * as folders from "@/lib/olivia/v2/toolExecutors/bridgePhotoFolders";
import { prepareBridgePhotoScope } from "@/lib/olivia/v2/toolExecutors/bridgePhotoScope";
import * as adobeMarks from "@/lib/photo-bridge/remoteRatings";
import * as inventory from "@/lib/photo-bridge/standalonePhotoSources";
import type { OliviaContextSnapshot } from "@/lib/olivia/v2/types";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { HERMES_OFFLINE_NOTICE } from "@/lib/hermes/fallback";

const jpgTool: NonNullable<OliviaContextSnapshot["photoTool"]> = {
  tool: "jpg-prep",
  label: "김대식",
  folderKey: "local:10bcb7c9-d8dc-4260-8635-5b26bef8d7f7/김대식",
  localKey: "local:10bcb7c9-d8dc-4260-8635-5b26bef8d7f7/김대식",
  windowId: "photo-tool:jpg-prep",
  sessionId: "4f31a22b-c3dd-42e5-98d8-0d0fa841c5e1",
};
const bridgeKey = "local:ad40663c-84d5-4b3d-9348-c23be25c22c6/1205_이경희부사장님(웨딩)/JPG전체";
const project = "1201_벨라비타(졸업공연)";
const recent = { recentFolders: [project, ...Array.from({ length: 20 }, (_, index) => `촬영 ${index}`)] };
const context: OliviaContextSnapshot = {
  revision: 0, recentActions: [], photoTool: jpgTool,
  bridgeSelection: { folderKey: bridgeKey, selectedCount: 52, source: "adobe" },
};

function form(task: string | null, fields?: {
  folder?: string;
  rating?: number;
  atLeast?: boolean;
  color?: string;
  selection?: boolean;
  edge?: number;
  quality?: number;
  pattern?: string;
  classification?: string;
  question?: boolean;
  negation?: boolean;
  confidence?: number;
}) {
  return {
    task,
    folder: { mode: fields?.folder ? "named" : "context", name: fields?.folder ?? null },
    filter: {
      kind: fields?.color ? "color" : fields?.rating ? "rating" : fields?.selection ? "selection" : "all",
      rating: fields?.rating ?? null, ratingAtLeast: fields?.atLeast ?? false, color: fields?.color ?? null,
    },
    options: {
      resizeLongEdge: fields?.edge ?? null, resizeQuality: fields?.quality ?? null,
      renamePattern: fields?.pattern ?? null, classifyScope: fields?.classification ?? null,
    },
    isQuestion: fields?.question ?? false,
    isNegation: fields?.negation ?? false,
    confidence: fields?.confidence ?? 0.95,
  };
}

const cases = [
  ["로우파일과 JPG 분리해줘", form("jpg-prep"), { task: "jpg-prep" }],
  ["JPG에서 5개 별점을 찾아 로우 매칭을 해라", form("raw-match", { rating: 5 }), { task: "raw-match", filter: { rating: { value: 5, atLeast: false } } }],
  ["고른 거 RAW 매칭해", form("raw-match", { selection: true }), { task: "raw-match", filter: { mode: "selection" } }],
  ["1201 벨라비타 jpg 정리", form("jpg-prep", { folder: project }), { task: "jpg-prep", folder: project }],
  ["별점 4개 이상 원본 뽑아줘", form("raw-match", { rating: 4, atLeast: true }), { task: "raw-match", filter: { rating: { value: 4, atLeast: true } } }],
  ["빨간 라벨만 로우 복사", form("raw-match", { color: "red" }), { task: "raw-match", filter: { source: "adobe", color: "red" } }],
  ["4000으로 줄여", form("resize", { edge: 4000 }), { task: "resize", options: { longEdge: 4000, quality: 95 } }],
  ["긴변 3000 품질 90 리사이즈", form("resize", { edge: 3000, quality: 90 }), { task: "resize", options: { longEdge: 3000, quality: 90 } }],
  ["파일명 서울온안과_001부터", form("rename", { pattern: "서울온안과_{001}" }), { task: "rename", options: { pattern: "서울온안과_{n}", startNumber: 1, digits: 3 } }],
  ["연출만 분류해", form("classification", { classification: "연출" }), { task: "classification", options: { classification: "연출" } }],
  ["프로필 정리해", form("classification", { classification: "프로필" }), { task: "classification", options: { classification: "프로필" } }],
  ["분류 결과 보여줘", form("classification-review"), { task: "classification-review" }],
  ["티컷 정리", form("tcut"), { task: "tcut" }],
  ["고른 거 보정하자", form("retouch", { selection: true }), { task: "retouch", filter: { mode: "selection" } }],
  ["원장님한테 셀렉 링크 보내", form("gallery-send", { selection: true }), { task: "gallery-send" }],
  ["고객이 고른 거 불러와", form("customer-import"), { task: "customer-import" }],
  ["ㄱㅁㅈ 매칭", form("raw-match"), { task: "raw-match" }],
  ["RAW 매칭 어떻게 해?", form("raw-match", { question: true }), { task: "raw-match" }, "question"],
  ["리사이즈 하지마", form("resize", { negation: true }), { task: "resize" }, "cancel"],
  ["오늘 날씨 어때", form(null), undefined],
] as const;

function hermesResponds(result: unknown) {
  vi.stubEnv("HERMES_BASE_URL", "https://hermes.example.test");
  vi.stubEnv("HERMES_API_SECRET", "test-only");
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ content: JSON.stringify(result), model: "hermes-test-model" }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const interpret = (message: string) => interpretBridgePhotoTurn({ message, context, recent });

function localRow(key: string, label: string, count: number): BridgeSelectionRow {
  const selectedFiles = Array.from({ length: count }, (_, index) => `IMG_${index}.JPG`);
  return {
    id: key, folder_key: key, nas_path: null, local_label: label, client_id: null, workflow_run_id: null,
    updated_at: "2026-12-08T00:00:00Z", source: "adobe", selected_files: selectedFiles, ratings: {}, color_labels: {}, excluded: [],
    selection_state: { fileCount: count, manual: [], removed: [], oliviaRatings: {}, ratingEdits: {}, oliviaColors: {},
      adobeRatings: {}, adobeColors: {}, criteria: { view: "all", rating: 5, color: null }, selectedSizes: {} },
  };
}

function fakeDb(rows: BridgeSelectionRow[]) {
  return {
    from: () => ({
      select: () => {
        let key = "";
        const query = {
          eq: (_column: string, value: string) => { key = value; return query; },
          order: () => query,
          range: async () => ({ data: rows, error: null }),
          maybeSingle: async () => ({ data: rows.find((row) => row.folder_key === key) ?? null, error: null }),
        };
        return query;
      },
    }),
  } as unknown as SupabaseClient;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Hermes first for Bridge photo chat", () => {
  it.each(cases)("uses the structured reply for %s", async (message, response, expected, kind: "execute" | "question" | "cancel" = "execute") => {
    const fetcher = hermesResponds(response);
    const result = await interpret(message);
    expect(result).toMatchObject({ engine: "hermes", model: "hermes-test-model", elapsedMs: expect.any(Number) });
    if (expected) expect(result.request).toMatchObject({ kind, tasks: [expected] });
    else expect(result.request).toBeUndefined();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("https://hermes.example.test/olivia/quote-reader", expect.objectContaining({ method: "POST" }));
    const payload = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(JSON.parse(payload.text)).toMatchObject({
      message, openTool: { task: "jpg-prep", folder: "김대식" }, bridge: { selectedCount: 52 },
      recentFolders: recent.recentFolders.slice(0, 20), tasks: expect.arrayContaining([{ id: "raw-match", label: expect.any(String) }]),
    });
  });

  it("does not replace a connected Hermes decision with the word rules", async () => {
    hermesResponds(form(null));
    expect((await interpret("로우파일과 JPG 분리해줘")).request).toBeUndefined();
    hermesResponds({ task: "raw-match" });
    const malformed = await interpret("고른 거 RAW 매칭해");
    expect(malformed.engine).toBe("hermes");
    expect(malformed.request).toMatchObject({ kind: "invalid", tasks: [] });
    hermesResponds(form("unregistered-task"));
    expect((await interpret("고른 거 RAW 매칭해")).request).toMatchObject({ kind: "invalid", tasks: [] });
  });

  it("asks one scoped confirmation with the guessed rating and performs no work until accepted", async () => {
    hermesResponds(form("raw-match", { rating: 5, confidence: 0.56 }));
    const reply = "그 별 다섯 개로 원본도";
    const { request } = await interpret(reply);
    const from = vi.fn();
    const first = await prepareBridgePhotoTurn({ db: { from } as unknown as SupabaseClient, context, request, reply });
    expect(first?.message).toBe("“김대식” 폴더의 ★5 RAW 매칭을 진행할까요?");
    expect(first?.choices).toHaveLength(2);
    expect(first?.start).toBeUndefined();
    expect(from).not.toHaveBeenCalled();
    const accepted = await prepareBridgePhotoTurn({ db: fakeDb([]), context, previous: first?.flow, reply: first!.choices![0].value });
    await expect(accepted?.start?.()).resolves.toMatchObject({ action: { bridgeChatTask: { folderKey: jpgTool.folderKey, localMarks: true } } });
  });

  it("routes a short execution request through the open RAW window without replacing its preview settings", async () => {
    const rawTool = { ...jpgTool, tool: "raw-match" as const, windowId: "photo-tool:raw-match" };
    const active = { ...context, photoTool: rawTool };
    hermesResponds(form("raw-match"));
    const reply = "해";
    const { request } = await interpretBridgePhotoTurn({ message: reply, context: active, recent });
    expect(request).toMatchObject({ kind: "execute", tasks: [{ task: "raw-match", runOpenTool: true }] });
    const turn = await prepareBridgePhotoTurn({ db: fakeDb([]), context: active, request, reply });
    await expect(turn?.start?.()).resolves.toMatchObject({
      action: { type: "OPEN_PHOTO_TOOL_COMMAND", target: rawTool, command: "run" },
      job: { kind: "local", task: "raw-match" },
    });
  });

  it.each(cases.slice(0, 5).map(([message, , expected]) => ({ message, expected })))("retains the emergency interpretation for $message when Hermes cannot connect", async ({ message, expected }) => {
    const fetcher = hermesResponds(null);
    fetcher.mockRejectedValue(new TypeError("connection refused"));
    const result = await interpret(message);
    expect(result).toMatchObject({ engine: "rules", health: "offline", fallbackNotice: HERMES_OFFLINE_NOTICE });
    expect(result.request).toMatchObject({ kind: "execute", tasks: [{ ...expected, ...(message.startsWith("1201") ? { folder: "1201_벨라비타" } : {}) }] });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["https://hermes.example.test/olivia/quote-reader", "https://hermes.example.test/health"]);
  });

  it("uses emergency rules for a failed reader while the Hermes health check is still online", async () => {
    const fetcher = hermesResponds(null);
    fetcher.mockResolvedValueOnce(Response.json({ error: "inference_failed" }, { status: 502 }));
    const result = await interpret("고른 거 RAW 매칭해");
    expect(result).toMatchObject({ engine: "rules", health: "online", fallbackReason: "API_ERROR(502)" });
    expect(result.fallbackNotice).not.toBe(HERMES_OFFLINE_NOTICE);
  });

  it.each([
    { message: "JPG에서 5개 별점을 찾아 로우 매칭을 해라", value: form("raw-match") },
    { message: "별점 4개 이상 원본 뽑아줘", value: form("raw-match", { rating: 4 }) },
  ])("asks once when Hermes drops the RAW condition in $message", async ({ message, value }) => {
    const fetcher = hermesResponds(value);
    const result = await interpret(message);
    expect(result).toMatchObject({
      engine: "hermes", request: { kind: "invalid", tasks: [], message: "RAW 매칭에 적용할 별점 조건을 한 번 더 알려 주실래요?" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(["hermes", "rules"])("targets the correct folder and explicit 52-photo selection with %s", async (engine) => {
    const projectKey = `local:0a240825-e21e-4335-9d83-5e668da90e7d/${project}`;
    const db = fakeDb([localRow(bridgeKey, "1205_이경희부사장님(웨딩)", 52), localRow(projectKey, project, 17)]);
    const interpretedTurn = async (index: number) => {
      const [reply, model] = cases[index];
      const fetcher = hermesResponds(model);
      if (engine === "rules") fetcher.mockRejectedValueOnce(new TypeError("connection refused"));
      const result = await interpret(reply);
      return prepareBridgePhotoTurn({ db, context, request: result.request, reply });
    };
    const jpg = await interpretedTurn(0);
    await expect(jpg?.start?.()).resolves.toMatchObject({ action: { command: "preview", target: jpgTool } });
    const rating = await interpretedTurn(1);
    await expect(rating?.start?.()).resolves.toMatchObject({
      action: { bridgeChatTask: { folderKey: jpgTool.folderKey, localMarks: true, filter: { rating: { value: 5 } } } },
    });
    const picked = await interpretedTurn(2);
    await expect(picked?.start?.()).resolves.toMatchObject({
      job: { count: 52 }, action: { bridgeChatTask: { folderKey: bridgeKey, selectedPaths: expect.arrayContaining(["IMG_0.JPG", "IMG_51.JPG"]) } },
    });
    const named = await interpretedTurn(3);
    await expect(named?.start?.()).resolves.toMatchObject({ action: { bridgeChatTask: { folderKey: projectKey } } });
  });

  it("reports the named miss and uses the contextual folder", async () => {
    hermesResponds(form("jpg-prep", { folder: "해당 없는 폴더" }));
    const original = folders.bridgePhotoFolderCandidates;
    vi.spyOn(folders, "bridgePhotoFolderCandidates").mockImplementation((db, current, request) =>
      request.folder ? Promise.resolve([]) : original(db, current, request));
    const reply = "해당 없는 폴더 JPG 정리";
    const turn = await prepareBridgePhotoTurn({ db: fakeDb([]), context, request: (await interpret(reply)).request, reply });
    expect(turn?.message).toContain("“해당 없는 폴더” 폴더를 찾지 못해");
    await expect(turn?.start?.()).resolves.toMatchObject({ action: { target: jpgTool, command: "preview" } });
  });

  it("uses live Adobe ratings and labels in a NAS folder without a saved selection", async () => {
    const nasPath = "root-2/Projects/2026/김대식/JPG전체";
    const folder = { key: `nas:${nasPath}`, nasPath, label: "김대식", row: null };
    const ratingCall = vi.spyOn(adobeMarks, "loadRemoteBridgeRatings").mockResolvedValue({
      folder: nasPath, scanned: 2, jpgOnly: true,
      ratings: [
        { key: "a", name: "A.JPG", relativePath: "A.JPG", rating: 4, colorLabel: 6 },
        { key: "b", name: "B.JPG", relativePath: "B.JPG", rating: 5, colorLabel: 7 },
      ],
    });
    vi.spyOn(inventory, "listStandaloneNasJpgs").mockResolvedValue([
      { name: "A.JPG", path: "A.JPG", size: 1500 }, { name: "B.JPG", path: "B.JPG", size: 2200 },
    ]);
    for (const [response, expected] of [
      [form("raw-match", { rating: 5 }), "B.JPG"],
      [form("raw-match", { color: "red" }), "A.JPG"],
    ] as const) {
      hermesResponds(response);
      const result = await interpret("별점 또는 라벨로 RAW 찾아줘");
      const scope = await prepareBridgePhotoScope(folder, result.request!.tasks[0]);
      expect(scope).toMatchObject({ paths: [expected], count: 1, needsLocalMarks: false });
    }
    expect(ratingCall).toHaveBeenCalledTimes(2);
    expect(ratingCall).toHaveBeenCalledWith(nasPath, expect.objectContaining({ jpgOnly: true }));
  });

  it("does not launch a second job when the completed scope and options match", async () => {
    hermesResponds(form("raw-match", { selection: true }));
    const reply = "고른 거 RAW 매칭해";
    const { request } = await interpret(reply);
    const db = fakeDb([localRow(bridgeKey, "1205_이경희부사장님(웨딩)", 52)]);
    const first = await prepareBridgePhotoTurn({ db, context, request, reply });
    const result = await first?.start?.();
    expect(result?.job).toBeDefined();
    const repeat = await prepareBridgePhotoTurn({ db, context: { ...context, finishedBridgePhotoJobs: [result!.job!.id] }, request, reply,
      recentRuns: [{ job: result!.job!, key: first!.repeatKey!, expiresAt: Date.now() + 60000 }] });
    expect(repeat?.message).toContain("이미 완료했습니다.");
    expect(repeat?.start).toBeUndefined();
  });

  // 2026-12-24 사용자 리포트: 고른 사진이 있는데도 채팅 RAW 매칭이 폴더 전체를 대상으로 말했다.
  describe("RAW matching keeps the photos picked in Bridge", () => {
    const bridgeLabel = "1205_이경희부사장님(웨딩)";
    const run = async (reply: string, response: unknown, active: OliviaContextSnapshot, rows: BridgeSelectionRow[]) => {
      hermesResponds(response);
      const { request } = await interpretBridgePhotoTurn({ message: reply, context: active, recent });
      return prepareBridgePhotoTurn({ db: fakeDb(rows), context: active, request, reply });
    };
    const picked = { job: { count: 52 }, action: { bridgeChatTask: { folderKey: bridgeKey, selectedPaths: expect.arrayContaining(["IMG_0.JPG", "IMG_51.JPG"]) } } };

    it.each(["로우 매칭해줘", "선택된 파일 로우 매칭해줘", "다 골랐어 로우 매칭해줘", "JPG전체 폴더에서 로우 매칭해줘"])(
      "uses the 52 picks for “%s” even when Hermes answers with the whole folder", async (reply) => {
        for (const photoTool of [undefined, jpgTool, { ...jpgTool, tool: "raw-match" as const, windowId: "photo-tool:raw-match", folderKey: bridgeKey, localKey: bridgeKey }]) {
          const turn = await run(reply, form("raw-match"), { ...context, photoTool }, [localRow(bridgeKey, bridgeLabel, 52)]);
          expect(turn?.message).toContain("52장 RAW 매칭");
          expect(turn?.message).not.toContain("전체");
          await expect(turn?.start?.()).resolves.toMatchObject(picked);
        }
      });

    it("uses the saved picks after the Bridge window is closed", async () => {
      const active = { ...context, photoTool: undefined, bridgeSelection: undefined };
      const row = localRow(bridgeKey, bridgeLabel, 52);
      const db = { from: () => ({ select: () => {
        const query = { eq: () => query, order: () => query, limit: () => query, maybeSingle: async () => ({ data: row, error: null }) };
        return query;
      } }) } as unknown as SupabaseClient;
      hermesResponds(form("raw-match"));
      const { request } = await interpretBridgePhotoTurn({ message: "로우 매칭해줘", context: active, recent });
      const turn = await prepareBridgePhotoTurn({ db, context: active, request, reply: "로우 매칭해줘" });
      await expect(turn?.start?.()).resolves.toMatchObject(picked);
    });

    it("prefers the folder with picks when the named shoot also has an empty JPG전체 record", async () => {
      const pickedKey = bridgeKey.replace("/JPG전체", "");
      const active = { ...context, photoTool: undefined, bridgeSelection: { ...context.bridgeSelection!, folderKey: pickedKey } };
      const turn = await run("1205 이경희 로우 매칭해줘", form("raw-match", { folder: "1205 이경희" }), active,
        [localRow(bridgeKey, bridgeLabel + " / JPG전체", 0), localRow(pickedKey, bridgeLabel, 52)]);
      await expect(turn?.start?.()).resolves.toMatchObject({ job: { count: 52 }, action: { bridgeChatTask: { folderKey: pickedKey } } });
    });

    it("does not swap in the Bridge picks when another shoot was named", async () => {
      const otherKey = `local:0a240825-e21e-4335-9d83-5e668da90e7d/${project}`;
      const turn = await run("1201 벨라비타 로우 매칭해줘", form("raw-match", { folder: project }), context,
        [localRow(bridgeKey, bridgeLabel, 52), localRow(otherKey, project, 17)]);
      await expect(turn?.start?.()).resolves.toMatchObject({ job: { count: 17 }, action: { bridgeChatTask: { folderKey: otherKey } } });
    });

    it("keeps the picks of the open work window when that folder has its own", async () => {
      const turn = await run("로우 매칭해줘", form("raw-match"), context,
        [localRow(bridgeKey, bridgeLabel, 52), localRow(jpgTool.folderKey, "김대식", 9)]);
      await expect(turn?.start?.()).resolves.toMatchObject({ job: { count: 9 }, action: { bridgeChatTask: { folderKey: jpgTool.folderKey } } });
    });

    it("says the picks are not saved yet instead of falling back to the whole folder", async () => {
      await expect(run("로우 매칭해줘", form("raw-match"), { ...context, photoTool: undefined }, [localRow(bridgeKey, bridgeLabel, 0)]))
        .rejects.toThrow("Bridge에서 고른 52장이 아직 저장되지 않았습니다.");
    });

    it("asks for picks instead of offering the whole folder when nothing is selected", async () => {
      const active = { ...context, photoTool: undefined, bridgeSelection: { ...context.bridgeSelection!, selectedCount: 0 } };
      const turn = await run("로우 매칭해줘", form("raw-match"), active, [localRow(bridgeKey, bridgeLabel, 0)]);
      expect(turn?.message).toContain("고른 사진이 없습니다");
      expect(turn?.message).not.toContain("폴더 전체");
      expect(turn?.choices).toBeUndefined();
    });

    it.each(["폴더 전체 로우 매칭해줘", "선택한 거 말고 전체로 로우 매칭해줘"])("still honours an explicit whole-folder request: %s", async (message) => {
      hermesResponds(form("raw-match"));
      expect((await interpret(message)).request).toMatchObject({ tasks: [{ filter: { mode: "all" } }] });
    });
  });
});
