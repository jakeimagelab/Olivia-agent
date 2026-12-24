import { describe, expect, it, vi } from "vitest";
import {
  createPersonSelectRemoteDataSource,
  createRemoteWorkerNasDataSource,
  isRemoteFolderUnavailable,
  mapRemoteWorkerFolderResult,
  PERSON_SELECT_FOLDER_TIMEOUT_MS,
  REMOTE_WORKER_NAS_CACHE_TTL_MS,
  RemoteNasDataSourceError,
} from "@/lib/remote-nas/remoteNasDataSource";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Remote Worker NAS data source", () => {
  it("reuses a completed folder result for 30 seconds and separates cache keys", async () => {
    let sequence = 0;
    const jobs = new Map<string, { path: string; foldersOnly: boolean }>();
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === "/api/remote-jobs" && init?.method === "POST") {
        const request = JSON.parse(String(init.body)) as { payload: { root?: boolean; remote_path?: string; folders_only?: boolean } };
        const id = `job-${++sequence}`;
        jobs.set(id, { path: request.payload.root ? "" : request.payload.remote_path ?? "", foldersOnly: request.payload.folders_only === true });
        return jsonResponse({ ok: true, job: { id, action: "LIST_FOLDER", status: "QUEUED" } });
      }
      const id = new URL(String(input), "https://olivia.test").searchParams.get("id") ?? "";
      const job = jobs.get(id)!;
      return jsonResponse({ ok: true, job: { id, action: "LIST_FOLDER", status: "COMPLETED", result: { ok: true, root: "Workstation(M.2SSD)", path: job.path, entries: [] } } });
    });
    const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 0 });

    expect(REMOTE_WORKER_NAS_CACHE_TTL_MS).toBe(30_000);
    const first = await source.listRoot({ foldersOnly: true });
    const cached = await source.listRoot({ foldersOnly: true });
    expect(cached).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(2);

    await source.listRoot();
    await source.listFolder("촬영", { foldersOnly: true });
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it("does not cache failed folder jobs", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, job: { id: "failed-job", action: "LIST_FOLDER", status: "QUEUED" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, job: { id: "failed-job", action: "LIST_FOLDER", status: "FAILED", error: "NAS 오류" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, job: { id: "success-job", action: "LIST_FOLDER", status: "QUEUED" } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, job: { id: "success-job", action: "LIST_FOLDER", status: "COMPLETED", result: { ok: true, root: "Workstation(M.2SSD)", path: "", entries: [] } } }));
    const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 0 });

    await expect(source.listRoot({ foldersOnly: true })).rejects.toThrow("NAS 오류");
    await expect(source.listRoot({ foldersOnly: true })).resolves.toMatchObject({ path: "" });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("maps the completed person-select root result and exposes both allowed roots", async () => {
    const completedResult = {
      ok: true,
      path: "",
      root: "PERSON_SELECT_ROOTS",
      displayPath: "허용 폴더",
      entries: [
        { name: "root-0", path: "root-0", displayName: "Workstation(M.2SSD)", displayPath: "Workstation(M.2SSD)", type: "folder", modifiedAt: null },
        { name: "root-1", path: "root-1", displayName: "UGnasync", displayPath: "UGnasync", type: "folder", modifiedAt: null },
      ],
    };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "PERSON_SELECT_LIST_FOLDER", status: "QUEUED" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: {
          id: "018e2f30-92af-78b1-8f21-67f4404f5027",
          action: "PERSON_SELECT_LIST_FOLDER",
          status: "COMPLETED",
          result: completedResult,
        },
      }));
    const source = createPersonSelectRemoteDataSource({ fetcher, pollIntervalMs: 0 });

    const result = await source.listRoot({ foldersOnly: true });

    expect(PERSON_SELECT_FOLDER_TIMEOUT_MS).toBe(45_000);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      action: "PERSON_SELECT_LIST_FOLDER",
      payload: { root: true, folders_only: true },
    });
    expect(result).toMatchObject({
      rootName: "PERSON_SELECT_ROOTS",
      path: "",
      displayPath: "허용 폴더",
      connection: { macStudio: "online", nas: "connected", source: "worker" },
    });
    expect(result.entries.map((entry) => entry.displayName).sort()).toEqual(["UGnasync", "Workstation(M.2SSD)"].sort());
  });

  it("keeps the person-select root alias while navigating a Korean nested folder", () => {
    const requestedPath = "root-1/2026(유그린)/서공예폴더/서공예원본폴더";
    const result = mapRemoteWorkerFolderResult({
      ok: true,
      path: requestedPath,
      root: "PERSON_SELECT_ROOTS",
      displayPath: "UGnasync/2026(유그린)/서공예폴더/서공예원본폴더",
      entries: [{
        name: "학교전달",
        path: `${requestedPath}/학교전달`,
        displayName: "학교전달",
        displayPath: "UGnasync/2026(유그린)/서공예폴더/서공예원본폴더/학교전달",
        type: "folder",
        modifiedAt: null,
      }],
    }, requestedPath, true, "PERSON_SELECT_ROOTS");

    expect(result).toMatchObject({
      rootName: "PERSON_SELECT_ROOTS",
      path: requestedPath,
      displayPath: "UGnasync/2026(유그린)/서공예폴더/서공예원본폴더",
    });
    expect(result.entries).toEqual([
      expect.objectContaining({
        displayName: "학교전달",
        path: `${requestedPath}/학교전달`,
      }),
    ]);
  });

  it("creates LIST_FOLDER, polls the job, and preserves an NFD raw path", async () => {
    const rawFolderName = "0819_진보형교수님".normalize("NFD");
    const rawEntryName = "진료실_현장".normalize("NFD");
    const rawEntryPath = `${rawFolderName}/${rawEntryName}`;
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "LIST_FOLDER", status: "QUEUED" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "LIST_FOLDER", status: "RUNNING" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: {
          id: "018e2f30-92af-78b1-8f21-67f4404f5027",
          action: "LIST_FOLDER",
          status: "COMPLETED",
          result: {
            ok: true,
            root: "Workstation(M.2SSD)",
            path: rawFolderName,
            displayPath: "0819_진보형교수님",
            entries: [{
              name: rawEntryName,
              type: "folder",
              path: rawEntryPath,
              displayPath: "0819_진보형교수님/진료실_현장",
              size: null,
              modifiedAt: "2026-08-19T23:50:13",
            }],
          },
        },
      }));
    const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 0 });

    const result = await source.listFolder(rawFolderName);

    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      action: "LIST_FOLDER",
      payload: { remote_path: rawFolderName },
    });
    expect(fetcher.mock.calls[1]?.[0]).toBe("/api/remote-jobs?id=018e2f30-92af-78b1-8f21-67f4404f5027");
    expect(result.connection).toEqual({ macStudio: "online", nas: "connected", source: "worker" });
    expect(result.entries[0]?.path).toBe(rawEntryPath);
    expect(result.entries[0]?.displayName).toBe("진료실_현장");
    expect(result.entries[0]?.path).not.toBe(result.entries[0]?.displayPath);
  });

  it("routes LIST_FOLDER through the selected worker", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "LIST_FOLDER", status: "QUEUED" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: {
          id: "018e2f30-92af-78b1-8f21-67f4404f5027",
          action: "LIST_FOLDER",
          status: "COMPLETED",
          result: { ok: true, root: "Workstation(M.2SSD)", path: "", entries: [] },
        },
      }));
    const source = createRemoteWorkerNasDataSource({
      fetcher,
      pollIntervalMs: 0,
      targetWorker: "jake-macbookpro-01",
    });

    await source.listRoot({ foldersOnly: true });

    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      action: "LIST_FOLDER",
      payload: { root: true, folders_only: true },
      target_worker: "jake-macbookpro-01",
    });
  });

  it("stops before creating a job when already aborted", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const source = createRemoteWorkerNasDataSource({ fetcher });
    const controller = new AbortController();
    controller.abort();

    await expect(source.listRoot({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels a queued Bridge lookup when a folder switch happens during job creation", async () => {
    const controller = new AbortController();
    const id = "018e2f30-92af-78b1-8f21-67f4404f5027";
    let finishCreation!: (response: Response) => void;
    const creation = new Promise<Response>((resolve) => { finishCreation = resolve; });
    const fetcher = vi.fn<typeof fetch>()
      .mockReturnValueOnce(creation)
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    const source = createRemoteWorkerNasDataSource({ fetcher });
    const found = source.lookupBridgeFolder({ mode: "map", basePath: "root-0/촬영", childNames: [], photoPaths: [] }, controller.signal);

    controller.abort();
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    finishCreation(jsonResponse({ job: { id, action: "LIST_FOLDER", status: "QUEUED" } }));

    await expect(found).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenLastCalledWith(`/api/remote-jobs?id=${id}`, { method: "DELETE", keepalive: true });
  });

  it("waits for a live Bridge worker through a queue delay longer than the ordinary folder timeout", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const queued = { id: "job-1", action: "LIST_FOLDER", status: "QUEUED" };
      const result = { mode: "find", candidates: [], complete: true };
      const fetcher = vi.fn<typeof fetch>(async () => jsonResponse({
        job: Date.now() - start < 26_000 ? queued : { ...queued, status: "COMPLETED", result },
      }));
      const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 1_000 });
      const found = source.lookupBridgeFolder({
        mode: "find", trail: ["JPG전체"], recentPaths: [],
        signature: { folders: [], jpgCount: 1, rawCount: 0, sample: ["IMG.JPG"], complete: true },
      });

      await vi.advanceTimersByTimeAsync(26_000);
      await expect(found).resolves.toMatchObject(result);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the explicit root contract for the Workstation top level", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "LIST_FOLDER", status: "QUEUED" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: {
          id: "018e2f30-92af-78b1-8f21-67f4404f5027",
          action: "LIST_FOLDER",
          status: "COMPLETED",
          result: { ok: true, root: "Workstation(M.2SSD)", path: "", entries: [] },
        },
      }));
    const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 0 });

    await source.listRoot({ foldersOnly: true });

    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      action: "LIST_FOLDER",
      payload: { root: true, folders_only: true },
    });
  });

  // 2026-12-24 사용자 리포트: 지난번에 쓴 BackUp(RAID)가 빠져 있으면 폴더 선택창이 오류에서 멈췄다.
  it("tells an unplugged drive apart from a worker that did not answer", async () => {
    const failed = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true, job: {
      id: "missing-drive", action: "LIST_FOLDER", status: "FAILED", error: "선택한 저장소가 워커에 연결되어 있지 않습니다.",
    } }));
    const unplugged = await createRemoteWorkerNasDataSource({ fetcher: failed, pollIntervalMs: 0 })
      .listFolder("drive-old/Projects").catch((cause: unknown) => cause);
    expect(isRemoteFolderUnavailable(unplugged)).toBe(true);
    const silent = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true, job: { id: "waiting", action: "LIST_FOLDER", status: "QUEUED" } }));
    const timedOut = await createRemoteWorkerNasDataSource({ fetcher: silent, pollIntervalMs: 1, timeoutMs: 20 })
      .listFolder("drive-old/Projects").catch((cause: unknown) => cause);
    expect(timedOut).toBeInstanceOf(RemoteNasDataSourceError);
    expect(isRemoteFolderUnavailable(timedOut)).toBe(false);
  });

  it("aborts a hanging Worker request at the shared deadline and reports the stage", async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }));
    const source = createRemoteWorkerNasDataSource({ fetcher, timeoutMs: 15 });

    await expect(source.listRoot()).rejects.toMatchObject({
      name: "RemoteNasDataSourceError",
      stage: "folder_lookup_job_creation",
      message: expect.stringContaining("잡 생성 시간이 초과"),
    });
  });

  it("requests folders only and defensively removes file entries", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "LIST_FOLDER", status: "QUEUED" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: {
          id: "018e2f30-92af-78b1-8f21-67f4404f5027",
          action: "LIST_FOLDER",
          status: "COMPLETED",
          result: {
            ok: true,
            root: "Workstation(M.2SSD)",
            path: "촬영",
            entries: [
              { name: "JPG", type: "folder", path: "촬영/JPG" },
              { name: "IMG_0001.JPG", type: "file", path: "촬영/IMG_0001.JPG", size: 10 },
            ],
          },
        },
      }));
    const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 0 });

    const result = await source.listFolder("촬영", { foldersOnly: true });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      action: "LIST_FOLDER",
      payload: { remote_path: "촬영", folders_only: true },
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ kind: "directory", path: "촬영/JPG" });
  });

  it("surfaces a Worker failure with online/unknown connection state", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: { id: "018e2f30-92af-78b1-8f21-67f4404f5027", action: "LIST_FOLDER", status: "QUEUED" },
      }))
      .mockResolvedValueOnce(jsonResponse({
        ok: true,
        job: {
          id: "018e2f30-92af-78b1-8f21-67f4404f5027",
          action: "LIST_FOLDER",
          status: "FAILED",
          error: "NAS가 연결되어 있지 않습니다.",
        },
      }));
    const source = createRemoteWorkerNasDataSource({ fetcher, pollIntervalMs: 0 });

    const promise = source.listRoot();
    await expect(promise).rejects.toBeInstanceOf(RemoteNasDataSourceError);
    await expect(promise).rejects.toMatchObject({
      message: "NAS가 연결되어 있지 않습니다.",
      connection: { macStudio: "online", nas: "unknown", source: "worker" },
    });
  });

  it("rejects an empty listFolder path before creating a Worker job", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const source = createRemoteWorkerNasDataSource({ fetcher });
    await expect(source.listFolder("")).rejects.toThrow("listRoot");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("filters system entries and rejects a different root", () => {
    const mapped = mapRemoteWorkerFolderResult({
      ok: true,
      root: "Workstation(M.2SSD)",
      path: "",
      entries: [
        { name: ".DS_Store", type: "file", path: ".DS_Store" },
        { name: "#recycle", type: "folder", path: "#recycle" },
        { name: "촬영", type: "folder", path: "촬영" },
      ],
    }, "");
    expect(mapped.entries.map((entry) => entry.displayName)).toEqual(["촬영"]);

    expect(() => mapRemoteWorkerFolderResult({
      ok: true,
      root: "AnotherShare",
      path: "",
      entries: [],
    }, "")).toThrow("허용되지 않은 NAS Root");
  });
});
