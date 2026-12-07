import { NextRequest, NextResponse } from "next/server";
import {
  bridgeSelectionWriteSchema,
  folderKeySchema,
  readBridgeSelection,
  saveBridgeSelection,
} from "@/lib/photo-bridge/node/sharedSelectionStorage";
import { nasBridgeSelectionKey } from "@/lib/photo-bridge/sharedSelection";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const headers = { "Cache-Control": "private, no-store" };

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers });
}

export async function GET(request: NextRequest) {
  if (!isAdminSession(request)) return fail("관리자 로그인이 필요합니다.", 401);
  const key = folderKeySchema.safeParse(request.nextUrl.searchParams.get("folderKey"));
  if (!key.success) return fail("Bridge 폴더 경로를 확인해 주세요.", 400);
  try {
    const selection = await readBridgeSelection(getSupabaseAdmin(), { folderKey: key.data });
    return NextResponse.json({ selection }, { headers });
  } catch (error) {
    console.error("[bridge-selections] read failed", error);
    return fail("Bridge 셀렉을 불러오지 못했습니다.", 503);
  }
}

export async function PUT(request: NextRequest) {
  if (!isAdminSession(request)) return fail("관리자 로그인이 필요합니다.", 401);
  const key = folderKeySchema.safeParse(request.nextUrl.searchParams.get("folderKey"));
  if (!key.success) return fail("Bridge 폴더 경로를 확인해 주세요.", 400);
  if (Number(request.headers.get("content-length")) > MAX_SNAPSHOT_BYTES) return fail("셀렉 목록이 너무 큽니다.", 413);
  const raw = await request.text().catch(() => "");
  if (Buffer.byteLength(raw, "utf8") > MAX_SNAPSHOT_BYTES) return fail("셀렉 목록이 너무 큽니다.", 413);
  const body = parseSnapshot(raw, key.data);
  if (!body) return fail("셀렉 목록과 경로를 확인해 주세요.", 400);
  try {
    const db = getSupabaseAdmin();
    const saved = await saveBridgeSelection(db, { ...body, folder_key: key.data });
    const selection = saved ?? await readBridgeSelection(db, { folderKey: key.data });
    return NextResponse.json({ selection }, { headers });
  } catch (error) {
    console.error("[bridge-selections] write failed", error);
    return fail("Bridge 셀렉을 저장하지 못했습니다.", 503);
  }
}

function parseSnapshot(raw: string, key: string) {
  try {
    const parsed = bridgeSelectionWriteSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const path = parsed.data.nas_path;
    if (path === null ? !key.startsWith("local:") : nasBridgeSelectionKey(path) !== key) return null;
    return parsed.data;
  } catch {
    return null;
  }
}
