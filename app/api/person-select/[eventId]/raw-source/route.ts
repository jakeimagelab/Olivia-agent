import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { connectRawSource, isJpgFolderPath, RawSourceError } from "@/lib/person-select/server/rawSource";

export const maxDuration = 60;

export async function POST(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await context.params;
  const body = await request.json().catch(() => null);
  const path = body?.source_relative_path;
  const previous = body?.previous_source_relative_path;
  if (!isRemoteJobUuid(eventId) || !isJpgFolderPath(path) || !(previous === null || typeof previous === "string")) {
    return Response.json({ ok: false, error: "프로젝트와 Mac Studio의 JPG 원본 폴더를 확인해 주세요." }, { status: 400 });
  }
  try {
    const result = await connectRawSource(getSupabaseAdmin(), eventId, path, previous, request.signal);
    return Response.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof RawSourceError) return Response.json({ ok: false, error: error.message }, { status: error.status });
    console.error("[person-select] JPG source verification failed", { eventId });
    return Response.json({ ok: false, error: "원본 폴더를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  }
}
