#!/usr/bin/env node

import path from "node:path";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import sharp from "sharp";
import { getSupabaseAdmin } from "@/lib/supabase";
import { classifyPersonFolderName, derivePersonLoginName, normalizeLoginName, normalizeNfc, parseGroupFolderName, parsePersonFolderName } from "@/lib/person-select/core";
import { createUniquePin } from "@/lib/person-select/serverSecurity";
import { PERSON_FOLDER_CATEGORY, type PersonSelectCategory } from "@/lib/person-select/types";
import { ensurePersonSelectBucket, PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { resolvePersonSelectSourcePath } from "@/lib/person-select/sourceRoots";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { isOriginalFolder, isPersonSelectJpegFile, originalFolderSummary, type PersonSelectImportLayout } from "@/lib/person-select/localImportRecords";
import { saveOriginalFolders } from "@/lib/person-select/server/originalFolders";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";

type Mapping = { folder: string; category: string; owner: "person" | "group" };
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

type Ownership = Pick<Candidate, "category" | "ownerName" | "ownerGroup">;

async function collectOriginals(
  root: string, directory: string, owner: Ownership, files: Candidate[], folders: string[], signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const relative = (absolute: string) => normalizeNfc(path.relative(root, absolute).split(path.sep).join("/"));
  if (directory !== root) folders.push(relative(directory));
  for (const entry of await readdir(directory, { withFileTypes: true, encoding: "utf8" })) {
    signal?.throwIfAborted();
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory() && !isDeliveredRoundFolder(entry.name)) {
      await collectOriginals(root, absolutePath, owner, files, folders, signal);
    } else if (entry.isFile() && isPersonSelectJpegFile(entry.name)) {
      files.push({ absolutePath, relPath: relative(absolutePath), fileName: normalizeNfc(entry.name), ...owner });
    }
  }
}

export async function scanPersonSelectFolders(root: string, mappings: Mapping[], signal?: AbortSignal, folders: string[] = []) {
  const files: Candidate[] = [];
  const entries = await readdir(root, { withFileTypes: true, encoding: "utf8" });
  for (const mapping of mappings) {
    signal?.throwIfAborted();
    const category = entries.find((entry) => entry.isDirectory() && !entry.name.startsWith(".") && normalizeNfc(entry.name) === normalizeNfc(mapping.folder));
    if (!category) continue;
    const categoryRoot = path.join(root, category.name);
    for (const dir of await readdir(categoryRoot, { withFileTypes: true, encoding: "utf8" })) {
      signal?.throwIfAborted();
      if (!dir.isDirectory() || dir.name.startsWith(".") || isDeliveredRoundFolder(dir.name)) continue;
      const ownerName = mapping.owner === "person" ? parsePersonFolderName(dir.name, mapping.folder) : null;
      const ownerGroup = mapping.owner === "group" ? parseGroupFolderName(dir.name, mapping.folder) : null;
      if (!ownerName && !ownerGroup) continue;
      await collectOriginals(root, path.join(categoryRoot, dir.name), { category: mapping.category, ownerName, ownerGroup }, files, folders, signal);
    }
  }
  return files.sort((a, b) => a.relPath.localeCompare(b.relPath, "ko"));
}

/** 매핑되지 않은 학생사진은 절대 순회하지 않고, 결과 안내에만 남긴다. */
export async function findSkippedFolders(root: string, mappings: Mapping[]) {
  const mapped = new Set(mappings.map((mapping) => normalizeNfc(mapping.folder)));
  try {
    const entries = await readdir(root, { withFileTypes: true, encoding: "utf8" });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !mapped.has(normalizeNfc(entry.name)))
      .map((entry) => normalizeNfc(entry.name));
  } catch {
    return [];
  }
}

export async function scanProjectFolder(root: string, signal?: AbortSignal, folders: string[] = []) {
  const files: Candidate[] = [];
  await collectOriginals(root, root, { category: PERSON_FOLDER_CATEGORY.key, ownerName: null, ownerGroup: null }, files, folders, signal);
  return files.sort((a, b) => a.relPath.localeCompare(b.relPath, "ko"));
}

/** 첫 단계에서만 고객을 정하고, 그 아래의 모든 JPG는 같은 고객에게 연결한다. */
export async function scanPersonFolders(root: string, signal?: AbortSignal, folders: string[] = []) {
  const files: Candidate[] = [];
  const groupFolders: string[] = [];
  const unnamedFolders: string[] = [];
  const emptyFolders: string[] = [];
  const entries = await readdir(root, { withFileTypes: true, encoding: "utf8" });
  for (const dir of entries) {
    signal?.throwIfAborted();
    if (!dir.isDirectory() || isDeliveredRoundFolder(dir.name)) continue;
    const kind = classifyPersonFolderName(dir.name);
    if (kind.kind === "skip") continue;
    if (kind.kind === "group") { groupFolders.push(normalizeNfc(dir.name)); continue; }
    if (kind.kind === "unnamed") { unnamedFolders.push(normalizeNfc(dir.name)); continue; }
    const before = files.length;
    await collectOriginals(root, path.join(root, dir.name), { category: PERSON_FOLDER_CATEGORY.key, ownerName: kind.name, ownerGroup: null }, files, folders, signal);
    if (files.length === before) emptyFolders.push(kind.name);
  }
  return { files: files.sort((a, b) => a.relPath.localeCompare(b.relPath, "ko")), groupFolders, unnamedFolders, emptyFolders };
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
  let skippedFolders: string[] = [];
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
    skippedFolders = await findSkippedFolders(root, input.mappings);
  }
  signal.throwIfAborted();
  const { folderCount, additionalFolders } = originalFolderSummary(files.map((file) => file.relPath), folders);
  const peopleNames = event.access_mode === "project_shared" ? [] : [...new Set(files.map((file) => file.ownerName).filter((value): value is string => Boolean(value)))];
  if (input.dryRun) {
    process.stdout.write(`${JSON.stringify({ ok: true, dryRun: true, root, photoCount: files.length, folderCount, people: peopleNames, skippedFolders, groupFolders, unnamedFolders, emptyFolders, byCategory: Object.fromEntries([...new Set(files.map((file) => file.category))].map((category) => [category, files.filter((file) => file.category === category).length])) })}\n`);
    return;
  }
  await ensurePersonSelectBucket();
  // Custom CLI school mappings have no corresponding folder in the built-in school view.
  const visibleFolders = input.layout === "school" ? additionalFolders.filter((folder) => isOriginalFolder("school", folder)) : additionalFolders;
  await saveOriginalFolders(db, eventId, input.layout, visibleFolders);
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
  const { data: currentPeople } = await db.from("person_select_people").select("id,display_name,login_name,pin_code").eq("event_id", eventId);
  const peopleByLogin = new Map((currentPeople ?? []).map((person) => [person.login_name, person]));
  const peopleByDisplay = new Map((currentPeople ?? []).map((person) => [normalizeLoginName(person.display_name), person]));
  const usedPins = new Set((currentPeople ?? []).map((person) => person.pin_code));
  const createdPeople: { name: string; pin: string }[] = [];
  for (const displayName of peopleNames) {
    signal.throwIfAborted();
    const displayKey = normalizeLoginName(displayName);
    const loginName = derivePersonLoginName(displayName); if (peopleByDisplay.has(displayKey)) continue;
    const sameLogin = peopleByLogin.get(loginName);
    if (sameLogin) throw new Error(`${displayName}의 로그인 이름 '${loginName}'이 ${sameLogin.display_name}과 겹칩니다. 폴더 이름을 확인해 주세요.`);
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
  report(0, pending.length, "사진 가져오기를 시작합니다.");
  async function worker() {
    // 저장소 업로드와 이미지 등록을 끝낸 다음 취소 여부를 다시 확인한다.
    while (!signal.aborted) {
      const index = cursor++; const file = pending[index]; if (!file) return;
      try {
        const imageId = randomUUID(); const image = sharp(file.absolutePath, { failOn: "none" }).rotate(); const metadata = await image.metadata();
        const thumb = await image.clone().resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
        const preview = await image.clone().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
        const thumbPath = `${eventId}/${imageId}_thumb.jpg`; const previewPath = `${eventId}/${imageId}_preview.jpg`; const storage = db.storage.from(PERSON_SELECT_BUCKET);
        const [a, b] = await Promise.all([storage.upload(thumbPath, thumb, { contentType: "image/jpeg" }), storage.upload(previewPath, preview, { contentType: "image/jpeg" })]);
        if (a.error || b.error) throw a.error || b.error;
        const owner = accessMode !== "project_shared" && file.ownerName ? peopleByDisplay.get(normalizeLoginName(file.ownerName)) : null;
        const { error } = await db.from("person_select_images").insert({ id: imageId, event_id: eventId, category_key: file.category, owner_person_id: owner?.id ?? null, owner_group: file.ownerGroup, original_file_name: file.fileName, source_rel_path: file.relPath, thumb_path: thumbPath, preview_path: previewPath, width: metadata.width ?? null, height: metadata.height ?? null, sort_order: index });
        if (error) throw error; imported += 1;
      } catch (error) { failed.push({ file: file.relPath, reason: error instanceof Error ? error.message : "가져오기 실패" }); }
      report(index + 1, pending.length, file.fileName);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pending.length)) }, () => worker()));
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
