import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCoalescedProgressReporter,
  createRunnerInvocation,
  parseClaimedJob,
  resolveRunnerError,
  runClaimedJob,
  type ClaimedRemoteJob,
} from "@/scripts/mac-studio-remote-bridge";

const repoRoot = process.cwd();
const temporaryDirectories: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function job(action: string, payload: Record<string, unknown>): ClaimedRemoteJob {
  return { job_id: "018e2f30-92af-78b1-8f21-67f4404f5027", action, payload };
}

describe("Mac Studio Worker repository scripts", () => {
  it("coalesces superseded progress while preserving the latest snapshot", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstRequest = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sent: Record<string, unknown>[] = [];
    const reporter = createCoalescedProgressReporter(async (progress) => {
      sent.push(progress);
      if (sent.length === 1) await firstRequest;
    }, { intervalMs: 500 });

    reporter.push({ stage: "PREPARING", current: 0, total: 473, message: "시작" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    reporter.push({ stage: "PREPARING", current: 1, total: 473, message: "첫 파일" });
    reporter.push({ stage: "PREPARING", current: 472, total: 473, message: "마지막 전 파일" });
    reporter.push({ stage: "PREPARING", current: 473, total: 473, message: "마지막 파일" });
    releaseFirst?.();
    await reporter.flush();

    expect(sent).toEqual([
      { stage: "PREPARING", current: 0, total: 473, message: "시작" },
      { stage: "PREPARING", current: 473, total: 473, message: "마지막 파일" },
    ]);
  });

  it("waits for the last coalesced progress report before terminal reporting continues", async () => {
    let releaseFirst: (() => void) | undefined;
    let releaseLast: (() => void) | undefined;
    const firstRequest = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const lastRequest = new Promise<void>((resolve) => { releaseLast = resolve; });
    const sent: number[] = [];
    const reporter = createCoalescedProgressReporter(async (progress) => {
      sent.push(Number(progress.current));
      if (sent.length === 1) await firstRequest;
      if (sent.length === 2) await lastRequest;
    }, { intervalMs: 0 });

    reporter.push({ stage: "PREPARING", current: 0, total: 2, message: "시작" });
    await vi.waitFor(() => expect(sent).toEqual([0]));
    reporter.push({ stage: "PREPARING", current: 2, total: 2, message: "완료" });
    const flush = reporter.flush();
    releaseFirst?.();
    await vi.waitFor(() => expect(sent).toEqual([0, 2]));
    let flushed = false;
    void flush.then(() => { flushed = true; });
    await Promise.resolve();
    expect(flushed).toBe(false);
    releaseLast?.();
    await flush;
    expect(flushed).toBe(true);
  });

  it.each([
    ["PERSON_SELECT_IMPORT", "person-select-import.ts", "importedCount"],
    ["PERSON_SELECT_DELIVERY_IMPORT", "person-select-delivery-import.ts", "uploadedCount"],
  ])("reports partial results after canceling a running %s", async (action, script, countKey) => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-import-cancel-"));
    temporaryDirectories.push(root);
    await mkdir(path.join(root, "scripts"));
    await symlink(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"));
    await writeFile(path.join(root, "scripts", script), `
      const timeout = setTimeout(() => process.exit(1), 4000);
      process.on("SIGTERM", () => {
        clearTimeout(timeout);
        process.stdout.write(JSON.stringify({ ok: true, canceled: true, ${countKey}: 1 }));
      });
      process.stderr.write('OLIVIA_REMOTE_PROGRESS {"stage":"PREPARING","current":1,"total":3}\\n');
    `, "utf8");

    vi.stubEnv("REMOTE_API_BASE", "https://olivia.example.test");
    vi.stubEnv("OLIVIA_WORKER_TOKEN", "existing-worker-token");
    const reports: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("/cancel-request?")) {
        return Response.json({ cancelRequested: reports.some((report) => Boolean(report.progress)) });
      }
      reports.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ ok: true });
    }));

    await expect(runClaimedJob(job(action, {
      event_id: "event-1",
      source_relative_path: "project-photos",
      layout: "project",
    }), root)).resolves.toBe(true);
    expect(reports.map((report) => report.status)).toEqual(["RUNNING", "RUNNING", "CANCELED"]);
    expect(reports.at(-1)?.result).toEqual({ ok: true, canceled: true, [countKey]: 1 });
  });

  it("maps all PHASE 6 actions to their existing runners", () => {
    const prepare = createRunnerInvocation(job("PHOTO_PREPARE_SOURCE", {
      source_relative_path: "0918_삼칠갈비",
    }), repoRoot);
    const stage = createRunnerInvocation(job("PHOTO_STAGE_JPG", {
      source_relative_path: "0918_삼칠갈비",
      destination_relative_path: "0918_삼칠갈비",
    }), repoRoot);
    const classify = createRunnerInvocation(job("PHOTO_CLASSIFY_WORK", {
      work_relative_path: "0918_삼칠갈비",
      department: "dermatology",
      shooting_mode: "field",
      expected_jpg_count: 2584,
      expected_jpg_bytes: 123456,
    }), repoRoot);

    expect(prepare?.args).toContain(path.join(repoRoot, "scripts/photo-prepare-source-runner.ts"));
    expect(prepare?.args).toContain("0918_삼칠갈비");
    expect(stage?.args).toContain(path.join(repoRoot, "scripts/photo-stage-jpg-runner.ts"));
    expect(stage?.args).toContain("--destination-relative-path");
    expect(classify?.args).toContain(path.join(repoRoot, "scripts/photo-classify-work-runner.ts"));
    expect(classify?.args).toEqual(expect.arrayContaining([
      "--expected-jpg-count", "2584", "--expected-jpg-bytes", "123456",
    ]));
  });

  it("keeps macOS awake while the video interview runner is active", () => {
    const invocation = createRunnerInvocation(job("VIDEO_INTERVIEW_ANALYZE", {
      source_relative_path: "1004_인터뷰",
      context: "원장 인터뷰",
    }), repoRoot);

    expect(invocation?.args).toContain(path.join(repoRoot, "scripts/video-interview-runner.ts"));
    expect(invocation?.killProcessGroup).toBe(true);
    if (process.platform === "darwin") {
      expect(invocation?.command).toBe("/usr/bin/caffeinate");
      expect(invocation?.args.slice(0, 2)).toEqual(["-i", process.execPath]);
    } else {
      expect(invocation?.command).toBe(process.execPath);
    }
  });

  it("kills only video runner process groups while leaving photo runners unchanged", () => {
    const audio = createRunnerInvocation(job("VIDEO_AUDIO_EXTRACT", { source_relative_path: "1004_인터뷰" }), repoRoot);
    const photo = createRunnerInvocation(job("PHOTO_RESIZE", { project_relative_path: "1004_사진" }), repoRoot);
    expect(audio?.killProcessGroup).toBe(true);
    expect(photo?.killProcessGroup).toBeUndefined();
  });

  it("maps PERSON_SELECT_IMPORT to the dedicated Mac Studio runner", () => {
    const invocation = createRunnerInvocation(job("PERSON_SELECT_IMPORT", {
      event_id: "018e2f30-92af-78b1-8f21-67f4404f5027",
      source_relative_path: "서공예폴더/학교전달",
      mappings: [{ folder: "선생님프로필", category: "profile", owner: "person" }],
    }), repoRoot);
    expect(invocation?.args).toContain(path.join(repoRoot, "scripts/person-select-import.ts"));
    expect(invocation?.args).toEqual(expect.arrayContaining(["--event-id", "018e2f30-92af-78b1-8f21-67f4404f5027", "--source-relative-path", "서공예폴더/학교전달", "--mappings-json"]));
    expect(invocation?.killProcessGroup).toBeUndefined();
  });

  it("maps PHOTO_THUMBS to its read-only thumbnail runner", () => {
    const invocation = createRunnerInvocation(job("PHOTO_THUMBS", {
      remote_path: "1026_전주푸른안과/JPG전체",
      max_count: 400,
      offset: 800,
    }), repoRoot);
    expect(invocation?.args).toContain(path.join(repoRoot, "scripts/photo-thumbs-runner.ts"));
    expect(invocation?.args).toEqual(expect.arrayContaining([
      "--remote-path", "1026_전주푸른안과/JPG전체",
      "--max-count", "400",
      "--offset", "800",
    ]));
    expect(invocation?.killProcessGroup).toBeUndefined();
  });

  it("keeps the PHASE 6 action contract visible in both installed shell entrypoints", async () => {
    for (const script of ["worker.sh", "remote-bridge.sh"]) {
      const source = await readFile(path.join(repoRoot, "ops/mac-studio/bin", script), "utf8");
      expect(source).toContain("PHOTO_PREPARE_SOURCE");
      expect(source).toContain("PHOTO_STAGE_JPG");
      expect(source).toContain("PHOTO_CLASSIFY_WORK");
    }
  });

  it("does not supervise the per-job bridge and restarts a stale NAS watcher heartbeat", async () => {
    const source = await readFile(path.join(repoRoot, "ops/mac-studio/OliviaWorker/main.swift"), "utf8");
    expect(source).not.toContain("let remoteBridge = ManagedProcess");
    expect(source).not.toContain("supervisor.addAndStart(remoteBridge)");
    expect(source).toContain("restartIfHeartbeatStale");
    expect(source).toContain("nas-watcher-heartbeat");
    expect(source).toContain("maxAgeSeconds: 5 * 60");
    expect(source).toContain("gitCloneRepoPath = \"\\(home)/olivia-worker\"");
  });

  it("keeps old app bridge launches idle and reports watcher/revision diagnostics", async () => {
    const bridge = await readFile(path.join(repoRoot, "ops/mac-studio/bin/remote-bridge.sh"), "utf8");
    const worker = await readFile(path.join(repoRoot, "ops/mac-studio/bin/worker.sh"), "utf8");
    const installer = await readFile(path.join(repoRoot, "ops/mac-studio/install-worker-bin.sh"), "utf8");
    expect(bridge).toContain("if (( $# == 0 ))");
    expect(worker).toContain("x-olivia-photo-watcher-last-scan-at");
    expect(worker).toContain("x-olivia-photo-watcher-progress");
    expect(worker).toContain("x-olivia-worker-rev");
    expect(installer).toContain("installed-rev");
    expect(installer).toContain("installed-repo-root");
    expect(installer).toContain("git -C \"$REPO_ROOT\" rev-parse HEAD");
    expect(installer).toContain("scripts/photo-thumbs-runner.ts");
    expect(installer).toContain("scripts/video-interview-runner.ts");
    expect(bridge).toContain("$WORKER_HOME/state/installed-repo-root");
    expect(bridge).toContain("scripts/photo-thumbs-runner.ts");
  });

  it("makes resident NAS watcher startup failures visible and terminal", async () => {
    const source = await readFile(path.join(repoRoot, "scripts/nas-backup-watcher.ts"), "utf8");
    expect(source).toContain("startPhotoWatcherWithLockRetry");
    expect(source).toContain("if (dualWatcherTimer) clearInterval(dualWatcherTimer)");
    expect(source).toContain("console.error(line)");
    expect(source).toContain("console.log(line)");
    expect(source).toContain("if (!once) process.exit(1)");
    expect(source).toContain("reportHeartbeat");
  });

  it("preserves a runner JSON error instead of replacing it with a generic message", () => {
    expect(resolveRunnerError({
      exitCode: 2,
      result: { ok: false, status: "REVIEW_REQUIRED", error: "동일 파일명 JPG 3건이 있습니다." },
      stdout: "",
      stderr: "other detail",
    })).toBe("동일 파일명 JPG 3건이 있습니다.");

    expect(resolveRunnerError({
      exitCode: 9,
      result: null,
      stdout: "",
      stderr: "permission denied: /Volumes/Workstation\n",
    })).toBe("permission denied: /Volumes/Workstation");
  });

  it("distinguishes an empty poll response from a malformed claimed job", () => {
    expect(parseClaimedJob({})).toBeNull();
    expect(() => parseClaimedJob({ action: "PHOTO_STAGE_JPG", payload: {} })).toThrow("job_id가 없습니다");
  });

  it.each([
    ["omitted", {}],
    ["empty", { remote_path: "" }],
    ["null", { remote_path: null }],
    ["explicit", { root: true }],
  ])("treats a %s LIST_FOLDER path as SOURCE_ROOT and preserves NFD entry paths", async (_label, payload) => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-list-root-"));
    temporaryDirectories.push(root);
    const rawFolderName = "0815_강지혜".normalize("NFD");
    await mkdir(path.join(root, rawFolderName));

    const reports: Record<string, unknown>[] = [];
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      reports.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const previousEnvironment = {
      REMOTE_API_BASE: process.env.REMOTE_API_BASE,
      OLIVIA_WORKER_TOKEN: process.env.OLIVIA_WORKER_TOKEN,
      SOURCE_ROOT: process.env.SOURCE_ROOT,
      OLIVIA_PHOTO_SOURCE_ROOT: process.env.OLIVIA_PHOTO_SOURCE_ROOT,
    };
    try {
      process.env.REMOTE_API_BASE = "https://olivia.example.test";
      process.env.OLIVIA_WORKER_TOKEN = "existing-worker-token";
      process.env.SOURCE_ROOT = root;
      delete process.env.OLIVIA_PHOTO_SOURCE_ROOT;

      await expect(runClaimedJob(job("LIST_FOLDER", payload), repoRoot)).resolves.toBe(true);

      const completed = reports.at(-1);
      expect(completed?.status).toBe("COMPLETED");
      expect(completed?.result).toMatchObject({
        ok: true,
        path: "",
        displayPath: "",
        entries: [{
          name: rawFolderName,
          displayName: "0815_강지혜",
          path: rawFolderName,
          displayPath: "0815_강지혜",
          type: "folder",
        }],
      });
      expect(info).toHaveBeenCalledWith("[remote-bridge] LIST_FOLDER completed: ROOT");
    } finally {
      for (const [key, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("rejects a LIST_FOLDER payload that combines root and a child path", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-list-conflict-"));
    temporaryDirectories.push(root);
    const reports: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      reports.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const previousEnvironment = {
      REMOTE_API_BASE: process.env.REMOTE_API_BASE,
      OLIVIA_WORKER_TOKEN: process.env.OLIVIA_WORKER_TOKEN,
      SOURCE_ROOT: process.env.SOURCE_ROOT,
    };
    try {
      process.env.REMOTE_API_BASE = "https://olivia.example.test";
      process.env.OLIVIA_WORKER_TOKEN = "existing-worker-token";
      process.env.SOURCE_ROOT = root;

      await expect(runClaimedJob(job("LIST_FOLDER", { root: true, remote_path: "0911_WINF" }), repoRoot)).resolves.toBe(false);
      expect(reports.at(-1)).toMatchObject({ status: "FAILED" });
      expect(String(reports.at(-1)?.error)).toContain("동시에 지정");
    } finally {
      for (const [key, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("keeps rejecting unsafe LIST_FOLDER paths", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-list-unsafe-"));
    temporaryDirectories.push(root);
    const reports: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      reports.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const previousEnvironment = {
      REMOTE_API_BASE: process.env.REMOTE_API_BASE,
      OLIVIA_WORKER_TOKEN: process.env.OLIVIA_WORKER_TOKEN,
      SOURCE_ROOT: process.env.SOURCE_ROOT,
    };
    try {
      process.env.REMOTE_API_BASE = "https://olivia.example.test";
      process.env.OLIVIA_WORKER_TOKEN = "existing-worker-token";
      process.env.SOURCE_ROOT = root;

      await expect(runClaimedJob(job("LIST_FOLDER", { remote_path: "../outside" }), repoRoot)).resolves.toBe(false);
      expect(reports.at(-1)).toMatchObject({ status: "FAILED" });
      expect(String(reports.at(-1)?.error)).toContain("NAS Root 밖");
    } finally {
      for (const [key, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("passes zsh syntax checks", () => {
    for (const script of [
      "ops/mac-studio/bin/worker.sh",
      "ops/mac-studio/bin/remote-bridge.sh",
      "ops/mac-studio/install-worker-bin.sh",
      "ops/mac-studio/git-hooks/post-merge",
    ]) {
      expect(() => execFileSync("/bin/zsh", ["-n", path.join(repoRoot, script)])).not.toThrow();
    }
  });

  it("backs up an existing bin directory and installs repository scripts", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-install-"));
    temporaryDirectories.push(root);
    const workerHome = path.join(root, "OliviaWorker");
    const oldBin = path.join(workerHome, "bin");
    await mkdir(path.join(workerHome, "config"), { recursive: true });
    await mkdir(oldBin, { recursive: true });
    await writeFile(path.join(oldBin, "worker.sh"), "old worker\n", "utf8");
    await writeFile(path.join(oldBin, "remote-bridge.sh"), "old bridge\n", "utf8");
    await writeFile(path.join(workerHome, "config", "worker.env"), "KEEP_ME=1\n", "utf8");

    execFileSync("/bin/zsh", [path.join(repoRoot, "ops/mac-studio/install-worker-bin.sh")], {
      cwd: repoRoot,
      env: { ...process.env, OLIVIA_WORKER_HOME: workerHome, OLIVIA_SKIP_GIT_HOOK: "1" },
    });

    expect(await readFile(path.join(workerHome, "bin", "worker.sh"), "utf8"))
      .toBe(await readFile(path.join(repoRoot, "ops/mac-studio/bin/worker.sh"), "utf8"));
    expect(await readFile(path.join(workerHome, "config", "worker.env"), "utf8")).toBe("KEEP_ME=1\n");
    const backups = await readdir(path.join(workerHome, "backups"));
    expect(backups).toHaveLength(1);
    expect(await readFile(path.join(workerHome, "backups", backups[0], "bin", "worker.sh"), "utf8"))
      .toBe("old worker\n");
  });

  it("polls an empty queue once with the existing worker authentication headers", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-poll-"));
    temporaryDirectories.push(root);
    const fakeBin = path.join(root, "bin");
    const argumentsFile = path.join(root, "curl-arguments.txt");
    await mkdir(fakeBin);
    const fakeCurl = path.join(fakeBin, "curl");
    await writeFile(fakeCurl, `#!/bin/zsh
output=""
print -r -- "$@" > "$FAKE_CURL_ARGUMENTS_FILE"
while (( $# > 0 )); do
  if [[ "$1" == "-o" ]]; then output="$2"; shift 2; else shift; fi
done
print -r -- '{}' > "$output"
print -n -- '200'
`, "utf8");
    await chmod(fakeCurl, 0o755);

    await execFileAsync("/bin/zsh", [path.join(repoRoot, "ops/mac-studio/bin/worker.sh")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: fakeBin,
        FAKE_CURL_ARGUMENTS_FILE: argumentsFile,
        REMOTE_API_BASE: "https://olivia.example.test",
        OLIVIA_WORKER_TOKEN: "existing-worker-token",
        OLIVIA_WORKER_ID: "jake-macstudio-01",
        OLIVIA_WORKER_ONCE: "1",
        OLIVIA_REPO_ROOT: repoRoot,
      },
    });
    const curlArguments = await readFile(argumentsFile, "utf8");
    expect(curlArguments).toContain("Authorization: Bearer existing-worker-token");
    expect(curlArguments).toContain("x-olivia-worker: jake-macstudio-01");
    expect(curlArguments).toContain("x-olivia-openai-api-key-configured: false");
    expect(curlArguments).toContain("https://olivia.example.test/api/worker/next");
  });

  it("keeps idle queue pickup within the default 10 second ceiling", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-backoff-"));
    temporaryDirectories.push(root);
    const fakeBin = path.join(root, "bin");
    const sleepArguments = path.join(root, "sleep-arguments.txt");
    await mkdir(fakeBin);
    await writeFile(path.join(fakeBin, "curl"), `#!/bin/zsh
output=""
while (( $# > 0 )); do
  if [[ "$1" == "-o" ]]; then output="$2"; shift 2; else shift; fi
done
print -r -- '{}' > "$output"
print -n -- '200'
`, "utf8");
    await writeFile(path.join(fakeBin, "sleep"), `#!/bin/zsh
print -r -- "$1" >> "$FAKE_SLEEP_ARGUMENTS_FILE"
`, "utf8");
    await chmod(path.join(fakeBin, "curl"), 0o755);
    await chmod(path.join(fakeBin, "sleep"), 0o755);

    await execFileAsync("/bin/zsh", [path.join(repoRoot, "ops/mac-studio/bin/worker.sh")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: fakeBin,
        FAKE_SLEEP_ARGUMENTS_FILE: sleepArguments,
        REMOTE_API_BASE: "https://olivia.example.test",
        OLIVIA_WORKER_TOKEN: "existing-worker-token",
        OLIVIA_WORKER_ID: "jake-macstudio-01",
        OLIVIA_WORKER_MAX_POLLS: "5",
        OLIVIA_WORKER_POLL_SECONDS: "5",
        OLIVIA_REPO_ROOT: repoRoot,
      },
    });

    expect((await readFile(sleepArguments, "utf8")).trim().split("\n")).toEqual(["5", "10", "10", "10"]);
  });

  it("runs the self-check beside polling, repeats it when due, and stops with the worker", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-self-check-"));
    temporaryDirectories.push(root);
    const fakeBin = path.join(root, "bin");
    const calls = path.join(root, "calls.txt");
    const fakeBridge = path.join(root, "remote-bridge.sh");
    await mkdir(fakeBin);
    await writeFile(path.join(fakeBin, "curl"), "#!/bin/zsh\nwhile (( $# > 0 )); do [[ \"$1\" == \"-o\" ]] && print -r -- '{}' > \"$2\"; shift; done\nprint -n -- '200'\n", "utf8");
    await writeFile(path.join(fakeBin, "sleep"), "#!/bin/zsh\nexec /bin/sleep 0.1\n", "utf8");
    // 다음 점검 시각을 이미 지난 시각으로 적어, 다음 확인 때 바로 다시 하게 한다.
    await writeFile(fakeBridge, `#!/bin/zsh
[[ "$1" == "--self-check" ]] || exit 3
print -r -- check >> "${calls}"
print -r -- 1 > "$OLIVIA_WORKER_HOME/state/self-check-due"
`, "utf8");
    await Promise.all([path.join(fakeBin, "curl"), path.join(fakeBin, "sleep"), fakeBridge].map((file) => chmod(file, 0o755)));
    const worker = execFile("/bin/zsh", [path.join(repoRoot, "ops/mac-studio/bin/worker.sh")], {
      env: { ...process.env, PATH: `${fakeBin}:/usr/bin:/bin`, OLIVIA_WORKER_HOME: root, OLIVIA_REMOTE_BRIDGE_PATH: fakeBridge,
        OLIVIA_NAS_ROOT: root, REMOTE_API_BASE: "https://olivia.example.test", OLIVIA_WORKER_TOKEN: "existing-worker-token" },
    });
    const count = async () => (await readFile(calls, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
    try {
      await vi.waitFor(async () => expect(await count()).toBeGreaterThanOrEqual(2), { timeout: 10_000, interval: 100 });
    } finally {
      const closed = new Promise((resolve) => worker.once("exit", resolve));
      worker.kill("SIGTERM");
      await closed;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stopped = await count();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await count()).toBe(stopped);
  }, 20_000);

  it("polls every second briefly after completing a job, then returns to idle backoff", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-interactive-"));
    temporaryDirectories.push(root);
    const fakeBin = path.join(root, "bin");
    const counterFile = path.join(root, "counter.txt");
    const sleepArguments = path.join(root, "sleep-arguments.txt");
    const fakeBridge = path.join(root, "remote-bridge.sh");
    await mkdir(fakeBin);
    await writeFile(path.join(fakeBin, "curl"), `#!/bin/zsh
output=""
while (( $# > 0 )); do
  if [[ "$1" == "-o" ]]; then output="$2"; shift 2; else shift; fi
done
count=0
[[ -f "$FAKE_COUNTER_FILE" ]] && count="$(cat "$FAKE_COUNTER_FILE")"
(( count += 1 ))
print -r -- "$count" > "$FAKE_COUNTER_FILE"
if (( count == 1 )); then
  print -r -- '{"job_id":"job-1","action":"TEST","payload":{}}' > "$output"
else
  print -r -- '{}' > "$output"
fi
print -n -- '200'
`, "utf8");
    await writeFile(path.join(fakeBin, "sleep"), `#!/bin/zsh
print -r -- "$1" >> "$FAKE_SLEEP_ARGUMENTS_FILE"
`, "utf8");
    await writeFile(fakeBridge, `#!/bin/zsh
grep -q '"job_id"' "$2" && exit 0
exit 3
`, "utf8");
    await Promise.all([chmod(path.join(fakeBin, "curl"), 0o755), chmod(path.join(fakeBin, "sleep"), 0o755), chmod(fakeBridge, 0o755)]);

    await execFileAsync("/bin/zsh", [path.join(repoRoot, "ops/mac-studio/bin/worker.sh")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: fakeBin,
        FAKE_COUNTER_FILE: counterFile,
        FAKE_SLEEP_ARGUMENTS_FILE: sleepArguments,
        REMOTE_API_BASE: "https://olivia.example.test",
        OLIVIA_WORKER_TOKEN: "existing-worker-token",
        OLIVIA_WORKER_ID: "jake-macstudio-01",
        OLIVIA_REMOTE_BRIDGE_PATH: fakeBridge,
        OLIVIA_WORKER_MAX_POLLS: "5",
        OLIVIA_WORKER_POLL_SECONDS: "5",
        OLIVIA_WORKER_INTERACTIVE_POLL_SECONDS: "1",
        OLIVIA_WORKER_INTERACTIVE_WINDOW_SECONDS: "2",
        OLIVIA_REPO_ROOT: repoRoot,
      },
    });

    expect((await readFile(sleepArguments, "utf8")).trim().split("\n")).toEqual(["1", "1", "5", "10"]);
  });

  it("reports the actual PHASE 6 runner error instead of a generic failure", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-worker-bridge-"));
    temporaryDirectories.push(root);
    const jobFile = path.join(root, "job.json");
    const sourceRoot = path.join(root, "ssd1");
    const workRoot = path.join(root, "ssd2");
    await mkdir(sourceRoot);
    await mkdir(workRoot);
    await writeFile(jobFile, JSON.stringify(job("PHOTO_PREPARE_SOURCE", {
      source_relative_path: "0918_없는폴더",
    })), "utf8");

    const reports: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      reports.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const previousEnvironment = {
      REMOTE_API_BASE: process.env.REMOTE_API_BASE,
      OLIVIA_WORKER_TOKEN: process.env.OLIVIA_WORKER_TOKEN,
      OLIVIA_WORKER_ID: process.env.OLIVIA_WORKER_ID,
      OLIVIA_PHOTO_SOURCE_ROOT: process.env.OLIVIA_PHOTO_SOURCE_ROOT,
      OLIVIA_PHOTO_WORK_ROOT: process.env.OLIVIA_PHOTO_WORK_ROOT,
    };
    try {
      process.env.REMOTE_API_BASE = "https://olivia.example.test";
      process.env.OLIVIA_WORKER_TOKEN = "existing-worker-token";
      process.env.OLIVIA_WORKER_ID = "jake-macstudio-01";
      process.env.OLIVIA_PHOTO_SOURCE_ROOT = sourceRoot;
      process.env.OLIVIA_PHOTO_WORK_ROOT = workRoot;
      await expect(runClaimedJob(parseClaimedJob(JSON.parse(await readFile(jobFile, "utf8"))) as ClaimedRemoteJob, repoRoot))
        .resolves.toBe(false);

      expect(reports[0]?.status).toBe("RUNNING");
      expect(reports.at(-1)?.status).toBe("FAILED");
      const failed = reports.at(-1);
      expect(failed?.error).toEqual(expect.any(String));
      expect(String(failed?.error)).toContain("0918_없는폴더");
      expect(failed?.error).not.toBe("작업 실패");
    } finally {
      for (const [key, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
