import { NextRequest, NextResponse } from "next/server";
import { runHealthChecks } from "@/lib/health/service";
import { getSupabaseAdmin } from "@/lib/supabase";
import { expireQueuedPhotoTasks } from "@/lib/remote-jobs/node/expirePhotoTasks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const db = getSupabaseAdmin();
  const [result] = await Promise.all([
    runHealthChecks({ db, groups: ["mac_studio", "chat"] }),
    expireQueuedPhotoTasks(db).catch((error: unknown) => console.error("[health-live] photo queue expiry", error)),
  ]);
  return NextResponse.json({ ok: true, ...result });
}
