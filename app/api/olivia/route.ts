import { NextRequest } from "next/server";
// 기존 채널의 JSON 응답 계약을 유지한다.
import { processOliviaRequest } from "@/lib/assistant/core/legacyOliviaCore";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const body = await req.json();
  return processOliviaRequest(body, req);
}
