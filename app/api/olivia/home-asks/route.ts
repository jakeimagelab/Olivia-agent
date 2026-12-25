import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ensurePrimaryAssistantOwner } from "@/lib/assistant/owners/service";
import { answerHomeAsk, checkHomeAsks } from "@/lib/olivia/homeAsks";
import { requestPhotoResultCheck } from "@/lib/olivia/photoResultCheck";
import { tidyHomeConfirmations } from "@/lib/olivia/homeTidy";
import { reconcilePhotoJobResults } from "@/lib/olivia/photoJobResults";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// 승인 대기 여러 건을 한 번에 진행할 수 있다.
export const maxDuration = 120;

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("check") }),
  z.object({
    action: z.literal("answer"),
    askId: z.string().startsWith("home-ask:").max(200),
    answer: z.enum(["done", "not_done", "approve", "archive", "later"]),
    projectIds: z.array(z.uuid()).max(1000).optional(),
  }),
]);

export async function POST(req: NextRequest) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ ok: false, error: "요청 내용을 확인해 주세요." }, { status: 400 });
  try {
    const db = getSupabaseAdmin();
    const owner = await ensurePrimaryAssistantOwner(db);
    if (body.data.action === "check") {
      const recorded = await reconcilePhotoJobResults(db, owner.id).catch((error) => {
        console.error("[home-asks] 작업 결과 확인 실패", error);
        return 0;
      });
      // 자동으로 끝난 일정은 묻지 않도록, 질문을 만들기 전에 정리한다.
      const tidied = await tidyHomeConfirmations(db, owner.id).catch((error) => {
        console.error("[home-asks] 확인 목록 자동 정리 실패", error);
        return 0;
      });
      const changed = await checkHomeAsks(db, owner.id);
      await requestPhotoResultCheck(db).catch((error) => { console.error("[home-asks] 정리된 폴더 확인 요청 실패", error); });
      return NextResponse.json({ ok: true, changed: changed + recorded + tidied, tidied });
    }
    const { askId, answer, projectIds } = body.data;
    const result = await answerHomeAsk(db, { ownerId: owner.id, askId, answer, projectIds });
    if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
    return NextResponse.json(result);
  } catch (error) {
    console.error("[home-asks]", error);
    return NextResponse.json({ ok: false, error: "처리하지 못했어요. 다시 눌러 주세요." }, { status: 500 });
  }
}
