import type { SupabaseClient } from "@supabase/supabase-js";
import { isOriginalFolder, type PersonSelectImportLayout } from "../localImportRecords";
import { PERSON_SELECT_BUCKET } from "../server";

function folderObject(eventId: string, layout: PersonSelectImportLayout) {
  return `${eventId}/original-folders/${layout}.json`;
}

export function validateOriginalFolders(value: unknown, layout: PersonSelectImportLayout): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20_000) throw new Error("하위 폴더 목록을 확인해 주세요.");
  return [...new Set(value.map((path) => {
    if (typeof path !== "string" || !isOriginalFolder(layout, path)) throw new Error("올바르지 않은 하위 폴더 경로입니다.");
    return path.normalize("NFC").replace(/\\/g, "/");
  }))];
}

// Photos already persist their path. Only branches without photos need a private manifest.
export async function loadOriginalFolders(db: SupabaseClient, eventId: string, layout: PersonSelectImportLayout) {
  const { data, error } = await db.storage.from(PERSON_SELECT_BUCKET).download(folderObject(eventId, layout));
  if (error) {
    if (Number(error.status) === 404 || Number(error.statusCode) === 404 || /not found|does not exist/i.test(error.message)) return [];
    throw error;
  }
  return validateOriginalFolders(JSON.parse(await data.text()), layout);
}

export async function saveOriginalFolders(db: SupabaseClient, eventId: string, layout: PersonSelectImportLayout, folders: string[]) {
  if (!folders.length) return;
  const previous = await loadOriginalFolders(db, eventId, layout);
  const paths = validateOriginalFolders([...new Set([...previous, ...folders])], layout);
  if (paths.length === previous.length) return;
  const { error } = await db.storage.from(PERSON_SELECT_BUCKET).upload(folderObject(eventId, layout), JSON.stringify(paths), {
    contentType: "application/json", cacheControl: "0", upsert: true,
  });
  if (error) throw error;
}

export async function listOriginalFolderObjects(db: SupabaseClient, eventId: string) {
  const prefix = `${eventId}/original-folders`;
  const { data, error } = await db.storage.from(PERSON_SELECT_BUCKET).list(prefix);
  if (error) throw error;
  return data.filter((file) => /^(project|person-folders|school)\.json$/.test(file.name)).map((file) => `${prefix}/${file.name}`);
}
