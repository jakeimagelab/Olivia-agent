import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, PATCH, POST } from "@/app/api/conti/shares/[token]/route";
import { CONTI_SCENE_CONFLICT } from "@/lib/conti/hospitalSceneFields";

const { lookup, rpc } = vi.hoisted(() => ({ lookup: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: lookup }) }),
    }),
    rpc,
  }),
}));

const RUN = "10000000-1000-4000-8000-100000000000";
const SHARE = "20000000-2000-4000-8000-200000000000";
const ID = "30000000-3000-4000-8000-300000000000";
const TIME = "2026-12-07T12:00:00.012345+00:00";
const VERSION = { id: ID, baseUpdatedAt: TIME };

const params = { params: Promise.resolve({ token: "hospital-example" }) };
const request = (method: string, body: unknown) => new NextRequest("http://localhost/api/conti/shares/hospital-example", {
  method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
});
const allowed = { id: SHARE, run_id: RUN, audience: "hospital", can_edit: true, revoked_at: null };

describe("병원 링크 장면 편집", () => {
  beforeEach(() => {
    lookup.mockReset().mockResolvedValue({ data: allowed, error: null });
    rpc.mockReset().mockResolvedValue({
      data: { editedAt: TIME, scenes: [{ id: ID, updated_at: TIME, name: "로비", note: "먼저 촬영", internal_note: "내부 전용", field_sources: { note: "hospital", extra: { 내부: "노출 금지" } } }] },
      error: null,
    });
  });

  it("기존 링크의 run 범위에서 저장하고 공개 필드만 돌려준다", async () => {
    const response = await PATCH(request("PATCH", { scenes: [{ ...VERSION, description: "첫 줄\n둘째 줄", minutes: 20 }] }), params);
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("apply_conti_scene_changes", {
      target_run: RUN, share_id: SHARE, changes: [{ ...VERSION, fields: { description: "첫 줄\n둘째 줄", minutes: 20 } }],
      new_scene: null, scene_order: null,
    });
    const body = await response.json();
    expect(body.scenes[0]).toMatchObject({ id: ID, note: "먼저 촬영", updated_at: TIME });
    expect(body.scenes[0]).not.toHaveProperty("internal_note");
    expect(body.scenes[0]).not.toHaveProperty("field_sources");
  });

  it.each([
    { scenes: [{ ...VERSION, group_id: ID }] },
    { scenes: [{ ...VERSION, color: "#ffffff" }] },
    { scenes: [{ ...VERSION, internal_note: "변경" }] },
    { scenes: [{ ...VERSION, description: "a".repeat(2001) }] },
    { scenes: [{ ...VERSION, minutes: 1.5 }] },
    { scenes: [{ id: ID, name: "버전 누락" }] },
    { sceneOrder: [VERSION, VERSION] },
  ])("허용 외 값과 잘못된 형식을 거절한다 (%j)", async (body) => {
    expect((await PATCH(request("PATCH", body), params)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("병원 이외의 링크, 읽기 전용 및 취소된 링크의 쓰기를 거절한다", async () => {
    lookup.mockResolvedValueOnce({ data: { ...allowed, audience: "staff" } });
    expect((await PATCH(request("PATCH", { scenes: [{ ...VERSION, name: "차단" }] }), params)).status).toBe(403);
    lookup.mockResolvedValueOnce({ data: { ...allowed, can_edit: false } });
    expect((await POST(request("POST", { name: "차단" }), params)).status).toBe(403);
    lookup.mockResolvedValueOnce({ data: { ...allowed, revoked_at: TIME } });
    expect((await DELETE(request("DELETE", VERSION), params)).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("추가, 순서 및 삭제 요청의 쓰기를 분리하고 이전 버전은 409를 반환한다", async () => {
    expect((await POST(request("POST", { name: "추가 장면" }), params)).status).toBe(201);
    expect(rpc.mock.calls[0][1].new_scene).toEqual({ name: "추가 장면" });
    expect((await PATCH(request("PATCH", { sceneOrder: [VERSION] }), params)).status).toBe(200);
    expect(rpc.mock.calls[1][1].scene_order).toEqual([VERSION]);
    expect((await DELETE(request("DELETE", VERSION), params)).status).toBe(200);
    expect(rpc.mock.calls[2][1].changes).toEqual([{ ...VERSION, fields: { delete_requested: true } }]);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PT409" } });
    const conflict = await PATCH(request("PATCH", { scenes: [{ ...VERSION, name: "이전 창" }] }), params);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: CONTI_SCENE_CONFLICT });
  });
});
