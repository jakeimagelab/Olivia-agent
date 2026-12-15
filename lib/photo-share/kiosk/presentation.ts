import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase";
import { requireKioskProject } from "./server";
import { KIOSK_PRESENTATION_MODES, type KioskPresentationCommand, type KioskPresentationMode } from "./types";
import { KioskError, kioskUuid } from "./validation";

const PRESENTATION_BUCKET = "kiosk-presentation";
const storedCommand = z.object({ mode: z.enum(KIOSK_PRESENTATION_MODES), commandId: kioskUuid });

async function requirePresentationProjectId(field: "id" | "slug", value: string) {
  const project = await requireKioskProject(field, value);
  if (project.grid_mode_enabled !== true) throw new KioskError("상영 스크린을 찾지 못했습니다.", 404);
  return project.id;
}

export async function getKioskPresentation(field: "id" | "slug", value: string): Promise<KioskPresentationCommand> {
  const projectId = await requirePresentationProjectId(field, value);
  // A cache nonce bypasses the Storage CDN while the previous object version is invalidated.
  const { data, error } = await getSupabaseAdmin().storage.from(PRESENTATION_BUCKET)
    .download(projectId + ".json", { cacheNonce: randomUUID() }, { cache: "no-store" });
  if (error) {
    if (error.statusCode === "NoSuchKey" || (/^(404|not_found)$/i.test(error.statusCode ?? "") && /object not found/i.test(error.message))) {
      return { mode: "standby", commandId: null };
    }
    throw error;
  }
  return storedCommand.parse(JSON.parse(await data.text()));
}

export async function setKioskPresentation(projectId: string, mode: KioskPresentationMode): Promise<KioskPresentationCommand> {
  const id = await requirePresentationProjectId("id", projectId);
  const command = { mode, commandId: randomUUID() };
  const { error } = await getSupabaseAdmin().storage.from(PRESENTATION_BUCKET)
    .upload(id + ".json", Buffer.from(JSON.stringify(command)), {
      cacheControl: "0",
      contentType: "application/json",
      upsert: true,
    });
  if (error) throw error;
  return command;
}
