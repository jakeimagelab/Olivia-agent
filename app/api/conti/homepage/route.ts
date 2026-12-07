import { NextResponse, type NextRequest } from "next/server";
import { extractContiHomepage } from "@/lib/conti/readHomepage";

export const runtime = "nodejs";
export const maxDuration = 75;

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if ((!url && !text) || url.length > 500 || text.length > 61_000) {
    return NextResponse.json({ ok: false, error: "홈페이지 주소 또는 병원 소개 텍스트를 확인해 주세요." }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, source: await extractContiHomepage({ url, text }) });
  } catch (error) {
    console.error("[conti] 홈페이지 읽기 실패", error instanceof Error ? error.message : "unknown error");
    const creditError = error instanceof Error && error.message.startsWith("Claude 크레딧") ? error.message : "";
    return NextResponse.json({ ok: false, error: creditError || (text ? "붙여넣은 텍스트에서 병원 정보를 읽지 못했습니다." : "홈페이지를 읽지 못했습니다. PDF/이미지 불러오기 또는 텍스트 붙여넣기를 사용하세요.") }, { status: 422 });
  }
}
