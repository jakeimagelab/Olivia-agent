import { randomUUID } from "node:crypto";

import { getSupabaseAdmin } from "@/lib/supabase";
import { kioskPhotoPaths, removeKioskAssets, storeKioskPhoto } from "./images";
import type { KioskProject } from "./types";
import { KioskError, kioskFileName } from "./validation";

type SavedPhoto = { id: string; asset_id: string; grid_slot: number | null };
const fields = "id,asset_id,grid_slot";

export async function addKioskPhoto(project: Pick<KioskProject, "id" | "grid_mode_enabled">, file: File) {
  const name = kioskFileName.safeParse(file.name);
  if (!name.success) throw new KioskError("사진 파일 이름을 확인해 주세요.");
  const fileName = name.data;
  const db = getSupabaseAdmin();

  async function findPhoto() {
    const { data, error } = await db.from("kiosk_photos").select(fields)
      .eq("project_id", project.id).eq("file_name", fileName).maybeSingle<SavedPhoto>();
    if (error) throw error;
    return data;
  }

  async function finish(photo: SavedPhoto, added: boolean) {
    // Slot assignment is idempotent. A retry also completes an interrupted upload.
    if (photo.grid_slot === null && (added || project.grid_mode_enabled)) {
      const { error } = await db.rpc("kiosk_assign_photo_grid_slot", { p_project_id: project.id, p_photo_id: photo.id });
      if (error) throw new KioskError("사진은 등록됐습니다. 그리드 배치를 마치려면 같은 파일을 다시 선택해 주세요.", 503);
    }
    return { id: photo.id, added };
  }

  const existing = await findPhoto();
  if (existing) return finish(existing, false);

  const assetId = randomUUID();
  const { width, height } = await storeKioskPhoto(db, project.id, assetId, file);
  const staged = Object.values(kioskPhotoPaths(project.id, assetId));
  const { data, error } = await db.from("kiosk_photos").upsert({
    project_id: project.id, file_name: fileName, asset_id: assetId,
    ocr_text: "", matched_name: null, match_status: "확인필요", width, height,
  }, { onConflict: "project_id,file_name", ignoreDuplicates: true }).select(fields).maybeSingle<SavedPhoto>();
  if (data) return finish(data, true);

  // A concurrent uploader may have won, or the response to our own insert may have been lost.
  const saved = await findPhoto();
  if (saved?.asset_id === assetId) return finish(saved, true);
  if (!error || saved || /^[A-Z0-9]{5}$/.test(error.code)) {
    if (!await removeKioskAssets(db, staged)) await removeKioskAssets(db, staged);
  }
  if (saved) return finish(saved, false);
  if (error) throw error;
  throw new KioskError("사진 목록이 변경되었습니다. 같은 파일을 다시 선택해 주세요.", 409);
}
