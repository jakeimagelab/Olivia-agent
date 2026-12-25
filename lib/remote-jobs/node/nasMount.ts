import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { getPersonSelectRoots } from "@/lib/person-select/sourceRoots";
import { configuredNasRoot, isNasPath, NAS_DISCONNECTED_MESSAGE, usesNasPath } from "@/lib/remote-jobs/nasRoot";

const CHECK_TIMEOUT_MS = 3_000;
const CACHE_MS = 10_000;
let cached: { root: string; at: number; value: Promise<boolean> } | undefined;

/** 끊긴 NAS는 읽기가 끝나지 않을 수 있어, 별도 프로세스로 확인하고 3초 뒤에는 기다리지 않는다. */
function run(command: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
      child.kill("SIGKILL");
      child.unref();
    }, CHECK_TIMEOUT_MS);
    const child = execFile(command, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      clearTimeout(timer);
      resolve(error ? null : stdout);
    });
  });
}

/** 연결이 끊긴 뒤에도 /Volumes에 빈 폴더가 남을 수 있어 폴더가 있는 것만으로는 믿지 않는다. */
export async function isVolumeMounted(target: string): Promise<boolean> {
  const volume = /^\/Volumes\/[^/]+/u.exec(target.normalize("NFC"))?.[0];
  if (!volume) return true;
  const mounts = await run("/sbin/mount", []);
  return Boolean(mounts?.normalize("NFC").includes(` on ${volume} (`));
}

async function checkNasRoot(root: string): Promise<boolean> {
  return await isVolumeMounted(root) && await run("/bin/ls", ["-1", `${root}/`]) !== null;
}

/** fresh: 10초 동안 기억해 둔 값을 건너뛰고 지금 상태를 본다. */
export function isNasConnected(options: { fresh?: boolean } = {}): Promise<boolean> {
  const root = configuredNasRoot();
  if (options.fresh || !cached || cached.root !== root || Date.now() - cached.at > CACHE_MS) {
    cached = { root, at: Date.now(), value: checkNasRoot(root) };
  }
  return cached.value;
}

/** RAW 폴더 고르기에서 드라이브를 가리키는 번호. */
export function storageDriveId(root: string): string {
  return "drive-" + createHash("sha256").update(root.normalize("NFC")).digest("hex").slice(0, 20);
}

/** 워커 안에서만 풀 수 있는 `root-3/…`, `drive-…/…`까지 포함해 NAS 폴더를 쓰는 작업인지 본다. */
function jobUsesNas(payload: unknown): boolean {
  const nasRoot = configuredNasRoot();
  const nasIds = new Set([storageDriveId(nasRoot),
    ...getPersonSelectRoots().filter((root) => isNasPath(root.path, nasRoot)).map((root) => root.id)]);
  return usesNasPath(payload, (text) => isNasPath(text, nasRoot) || nasIds.has(text.split("/", 1)[0]));
}

/** NAS가 없는데 NAS 폴더 작업이 왔으면 드라이브를 뒤지지 않고 바로 이유를 알린다. */
export async function assertNasForJob(payload: unknown): Promise<void> {
  if (jobUsesNas(payload) && !await isNasConnected()) throw new Error(NAS_DISCONNECTED_MESSAGE);
}
