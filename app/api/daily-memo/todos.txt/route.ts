import { timingSafeEqual } from "node:crypto";
import { readStoredMemo } from "@/lib/olivia/dailyWorkMemoStorage";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function textResponse(body: string, status = 200) {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "private, no-store",
  });
  if (status === 401) headers.set("WWW-Authenticate", "Bearer");
  return new Response(body, { status, headers });
}

export async function GET(request: Request) {
  const token = process.env.OLIVIA_MENUBAR_TOKEN;
  if (!token) return textResponse("Unauthorized", 401);

  const expected = Buffer.from(`Bearer ${token}`);
  const supplied = Buffer.from(request.headers.get("Authorization") ?? "");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return textResponse("Unauthorized", 401);
  }

  try {
    const { todayISO } = buildOliviaRuntimeContext();
    const memo = await readStoredMemo(getSupabaseAdmin(), todayISO);
    const remaining = memo?.todo.filter(item => !item.completed) ?? [];
    const lines = remaining.map(item => {
      const text = item.text.replace(/\r\n|[\r\n\u2028\u2029]/g, " ").replaceAll("|", "/");
      return item.carriedOver ? `[이월] ${text}` : text;
    });
    return textResponse([String(lines.length), ...lines].join("\n"));
  } catch (error) {
    console.error("[daily-memo/todos.txt] read failed", error);
    return textResponse("Failed to read daily memo", 500);
  }
}
