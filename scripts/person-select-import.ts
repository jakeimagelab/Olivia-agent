#!/usr/bin/env node

import path from "node:path";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import sharp from "sharp";
import { getSupabaseAdmin } from "@/lib/supabase";
import { classifyPersonFolderName, derivePersonLoginName, normalizeLoginName, normalizeNfc } from "@/lib/person-select/core";
import { createUniquePin } from "@/lib/person-select/serverSecurity";
import { PERSON_FOLDER_CATEGORY, type PersonSelectCategory } from "@/lib/person-select/types";
import { ensurePersonSelectBucket, PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { resolvePersonSelectSourcePath } from "@/lib/person-select/sourceRoots";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { deriveLocalImportRecord, originalFolderSummary, type PersonSelectImportLayout, type SchoolOriginalMapping } from "@/lib/person-select/localImportRecords";
import { saveOriginalFolders } from "@/lib/person-select/server/originalFolders";

type Mapping = SchoolOriginalMapping;
type Candidate = { absolutePath: string; relPath: string; fileName: string; category: string; ownerName: string | null; ownerGroup: string | null };

function readArgs() {
  const values = process.argv.slice(2);
  const take = (flag: string) => { const i = values.indexOf(flag); return i >= 0 ? values[i + 1] : undefined; };
  const rawMaps = values.flatMap((value, i) => value === "--map" && values[i + 1] ? [values[i + 1]] : []);
  const mappingsJson = take("--mappings-json");
  const mappings: Mapping[] = mappingsJson ? JSON.parse(mappingsJson) : rawMaps.map((value) => {
    const [folder, rule] = value.split("="); const [category, owner] = (rule ?? "").split(":");
    if (!folder || !category || !["person", "group"].includes(owner)) throw new Error(`올바르지 않은 --map 값입니다: ${value}`);
    return { folder, category, owner: owner as "person" | "group" };
  });
  const requestedLayout = take("--layout");
  const layout: PersonSelectImportLayout = requestedLayout === "person-folders" || requestedLayout === "project" ? requestedLayout : "school";
  return { eventSlug: take("--event"), eventId: take("--event-id"), root: take("--root"), sourceRelativePath: take("--source-relative-path"), mappings, layout, dryRun: values.includes("--dry-run") };
}

function report(current: number, total: number, message: string) {
  process.stderr.write(`OLIVIA_REMOTE_PROGRESS ${JSON.stringify({ stage: "PREPARING", current, total, message })}\n`);
}

async function collectOriginals(
  root: string, layout: PersonSelectImportLayout, signal: AbortSignal | undefined, folders: string[], mappings?: Mapping[],
) {
  const files: Candidate[] = [];
  const pending = [root];
  async function scanDirectory(directory: string) {
    signal?.throwIfAborted();
    for (const entry of await readdir(directory, { withFileTypes: true, encoding: "utf8" })) {
      signal?.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      const absolutePath = path.join(directory, entry.name);
      const relPath = normalizeNfc(path.relative(root, absolutePath).split(path.sep).join("/"));
      if (entry.isDirectory()) {
        folders.push(relPath);
        pending.push(absolutePath);
      } else if (entry.isFile()) {
        const record = deriveLocalImportRecord(layout, relPath, mappings);
        if (record) {
          const { relativePath, ...metadata } = record;
          files.push({ absolutePath, relPath: relativePath, ...metadata });
        }
      }
    }
  }
  while (pending.length) {
    await Promise.all(pending.splice(-4).map(scanDirectory));
  }
  return files.sort((a, b) => a.relPath.localeCompare(b.relPath, "ko"));
}

export async function scanPersonSelectFolders(root: string, mappings: Mapping[], signal?: AbortSignal, folders: string[] = []) {
  return collectOriginals(root, "school", signal, folders, mappings);
}

export async function scanProjectFolder(root: string, signal?: AbortSignal, folders: string[] = []) {
  return collectOriginals(root, "project", signal, folders);
}

export async function scanPersonFolders(root: string, signal?: AbortSignal, folders: string[] = []) {
  const files = await collectOriginals(root, "person-folders", signal, folders);
  const withPhotos = new Set(files.map((file) => file.relPath.split("/")[0]));
  const groupFolders: string[] = [];
  const unnamedFolders: string[] = [];
  const emptyFolders: string[] = [];
  for (const folder of folders) {
    if (folder.includes("/")) continue;
    const kind = classifyPersonFolderName(folder);
    if (kind.kind === "group") groupFolders.push(folder);
    if (kind.kind === "unnamed") unnamedFolders.push(folder);
    if (kind.kind === "person" && !withPhotos.has(folder)) emptyFolders.push(folder);
  }
  return { files, groupFolders, unnamedFolders, emptyFolders };
}

export async function renderOriginalDerivatives(file: string) {
  const image = sharp(file, { failOn: "none" }).rotate();
  const [metadata, { data, info }] = await Promise.all([
    image.metadata(),
    image.resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .raw().toBuffer({ resolveWithObject: true }),
  ]);
  // Reuse decoded, oriented pixels without a second NAS read or JPEG generation loss.
  const pixels = sharp(data, { raw: info });
  const [thumb, preview] = await Promise.all([
    pixels.clone().resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer(),
    pixels.jpeg({ quality: 80 }).toBuffer(),
  ]);
  return { thumb, preview, metadata };
}

async function main(signal: AbortSignal) {
  const input = readArgs();
  if (input.layout === "school" && !input.mappings.length) throw new Error("가져오기 항목 매핑이 필요합니다.");
  const root = input.root
    ? (await resolvePersonSelectSourcePath(input.root)).canonicalPath
    : (await resolvePersonSelectSourcePath(input.sourceRelativePath ?? "")).canonicalPath;
  const db = getSupabaseAdmin();
  const query = db.from("person_select_events").select("id,slug,categories,access_mode");
  const { data: event, error: eventError } = input.eventId ? await query.eq("id", input.eventId).single() : await query.eq("slug", input.eventSlug ?? "").single();
  if (eventError || !event) throw new Error(eventError?.message || "행사를 찾을 수 없습니다.");
  const eventId = event.id;
  const accessMode = event.access_mode;
  const folders: string[] = [];
  let files: Candidate[];
  const skippedFolders: string[] = [];
  let groupFolders: string[] = [];
  let unnamedFolders: string[] = [];
  let emptyFolders: string[] = [];
  if (input.layout === "project") {
    files = await scanProjectFolder(root, signal, folders);
  } else if (input.layout === "person-folders") {
    const scanned = await scanPersonFolders(root, signal, folders);
    ({ files, groupFolders, unnamedFolders, emptyFolders } = scanned);
  } else {
    files = await scanPersonSelectFolders(root, input.mappings, signal, folders);
  }
  signal.throwIfAborted();
  const { folderCount } = originalFolderSummary(files.map((file) => file.relPath), folders);
  const peopleNames = event.access_mode === "project_shared" ? [] : [...new Set(files.map((file) => file.ownerName).filter((value): value is string => Boolean(value)))];
  if (input.dryRun) {
    process.stdout.write(`${JSON.stringify({ ok: true, dryRun: true, root, photoCount: files.length, folderCount, people: peopleNames, skippedFolders, groupFolders, unnamedFolders, emptyFolders, byCategory: Object.fromEntries([...new Set(files.map((file) => file.category))].map((category) => [category, files.filter((file) => file.category === category).length])) })}\n`);
    return;
  }
  await ensurePersonSelectBucket();
  await saveOriginalFolders(db, eventId, input.layout, folders);
  // 다음 단계(RAW 매칭)가 같은 폴더에서 원본을 찾도록 가져온 폴더와 방식을 행사에 남긴다.
  const eventUpdate: Record<string, unknown> = { source_layout: input.layout, updated_at: new Date().toISOString() };
  if (input.sourceRelativePath) eventUpdate.source_relative_path = input.sourceRelativePath;
  if (input.layout === "person-folders") {
    const categories = (Array.isArray(event.categories) ? event.categories : []) as PersonSelectCategory[];
    if (!categories.some((category) => category.key === PERSON_FOLDER_CATEGORY.key)) {
      const { count } = await db.from("person_select_images").select("id", { count: "exact", head: true }).eq("event_id", eventId);
      // 아직 사진이 하나도 없는 행사라면 학교용 기본 항목 대신 "사진" 항목 하나만 둔다.
      eventUpdate.categories = (count ?? 0) === 0 ? [PERSON_FOLDER_CATEGORY] : [...categories, PERSON_FOLDER_CATEGORY];
    }
  }
  signal.throwIfAborted();
  const { error: eventUpdateError } = await db.from("person_select_events").update(eventUpdate).eq("id", eventId);
  if (eventUpdateError) throw eventUpdateError;
  const currentPeople = await readAllPersonSelectRows((from, to) => db.from("person_select_people")
    .select("id,display_name,login_name,pin_code").eq("event_id", eventId).order("id").range(from, to));
  const peopleByLogin = new Map((currentPeople ?? []).map((person) => [person.login_name, person]));
  const peopleByDisplay = new Map((currentPeople ?? []).map((person) => [normalizeLoginName(person.display_name), person]));
  const usedPins = new Set((currentPeople ?? []).map((person) => person.pin_code));
  const createdPeople: { name: string; pin: string }[] = [];
  for (const displayName of peopleNames) {
    signal.throwIfAborted();
    const displayKey = normalizeLoginName(displayName);
    const loginName = derivePersonLoginName(displayName); if (peopleByDisplay.has(displayKey)) continue;
    if (peopleByLogin.has(loginName)) continue;
    const pin = createUniquePin(usedPins); usedPins.add(pin);
    const { data: person, error } = await db.from("person_select_people").insert({ event_id: eventId, display_name: displayName, login_name: loginName, pin_code: pin }).select("id,display_name,login_name,pin_code").single();
    if (error) throw error;
    peopleByLogin.set(loginName, person); peopleByDisplay.set(displayKey, person); createdPeople.push({ name: displayName, pin });
  }
  signal.throwIfAborted();
  const existingRows = await readAllPersonSelectRows((from, to) => db.from("person_select_images")
    .select("id,source_rel_path")
    .eq("event_id", eventId)
    .order("id")
    .range(from, to));
  const existing = new Set(existingRows.map((row) => row.source_rel_path));
  const pending = files.filter((file) => !existing.has(file.relPath));
  const failed: { file: string; reason: string }[] = [];
  let imported = 0; let cursor = 0;
  let lastReport = 0;
  // At most three original decodes and six in-flight storage/registration operations.
  const converters = Array.from({ length: 3 }, () => Promise.resolve());
  let nextConverter = 0;
  function convert(file: string) {
    const lane = nextConverter++ % converters.length;
    const task = converters[lane].then(() => {
      signal.throwIfAborted();
      return renderOriginalDerivatives(file);
    });
    converters[lane] = task.then(() => undefined, () => undefined);
    return task;
  }
  report(0, pending.length, "사진 가져오기를 시작합니다.");
  async function worker() {
    // 저장소 업로드와 이미지 등록을 끝낸 다음 취소 여부를 다시 확인한다.
    while (!signal.aborted) {
      const index = cursor++; const file = pending[index]; if (!file) return;
      try {
        const imageId = randomUUID();
        const { metadata, thumb, preview } = await convert(file.absolutePath);
        if (signal.aborted) return;
        const thumbPath = `${eventId}/${imageId}_thumb.jpg`; const previewPath = `${eventId}/${imageId}_preview.jpg`; const storage = db.storage.from(PERSON_SELECT_BUCKET);
        const [a, b] = await Promise.all([storage.upload(thumbPath, thumb, { contentType: "image/jpeg" }), storage.upload(previewPath, preview, { contentType: "image/jpeg" })]);
        if (a.error || b.error) {
          if (!a.error || !b.error) await storage.remove([a.error ? previewPath : thumbPath]);
          throw a.error || b.error;
        }
        const owner = accessMode !== "project_shared" && file.ownerName ? peopleByDisplay.get(normalizeLoginName(file.ownerName)) : null;
        const { error } = await db.from("person_select_images").insert({ id: imageId, event_id: eventId, category_key: file.category, owner_person_id: owner && owner.display_name === file.ownerName ? owner.id : null, owner_group: file.ownerGroup, original_file_name: file.fileName, source_rel_path: file.relPath, thumb_path: thumbPath, preview_path: previewPath, width: metadata.width ?? null, height: metadata.height ?? null, sort_order: index });
        if (error) {
          if (error.code === "23505") await storage.remove([thumbPath, previewPath]);
          throw error;
        }
        imported += 1;
      } catch (error) {
        if (signal.aborted && error === signal.reason) return;
        failed.push({ file: file.relPath, reason: error instanceof Error ? error.message : "가져오기 실패" });
      }
      const finished = imported + failed.length;
      if (finished === pending.length || Date.now() - lastReport >= 400) {
        report(finished, pending.length, file.fileName);
        lastReport = Date.now();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, pending.length)) }, () => worker()));
  const canceled = signal.aborted && imported + failed.length < pending.length;
  const result = { ok: failed.length === 0, canceled, eventId, photoCount: files.length, folderCount, importedCount: imported, skippedCount: files.length - pending.length, peopleCount: peopleByDisplay.size, createdPeople, skippedFolders, groupFolders, unnamedFolders, emptyFolders, failedCount: failed.length, failed };
  process.stdout.write(`${JSON.stringify(result)}\n`); if (failed.length && !canceled) process.exitCode = 1;
}

if (process.env.NODE_ENV !== "test") {
  const cancellation = new AbortController();
  process.on("SIGTERM", () => cancellation.abort());
  void main(cancellation.signal).catch((error: unknown) => {
    const canceled = cancellation.signal.aborted && error === cancellation.signal.reason;
    const result = canceled
      ? { ok: true, canceled, importedCount: 0 }
      : { ok: false, error: error instanceof Error ? error.message : "사진 가져오기 실패" };
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!canceled) process.exitCode = 1;
  });
}
