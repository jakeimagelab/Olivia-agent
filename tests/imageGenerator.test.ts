import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readImageResponse } from "@/lib/imageGenerator/response";

vi.mock("@/lib/ai/textMessages", () => ({ requestOliviaTextMessages: async () => Response.json({ content: [{ text: "prompt" }] }) }));

const page = readFileSync(path.resolve(__dirname, "../app/image-generator/page.tsx"), "utf8");

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

describe("리얼 이미지 디렉터", () => {
  it("두 버튼 모두 실제로 있는 서버 주소를 부르고, 실패 이유를 화면에 보여준다", () => {
    expect(page.match(/fetch\("\/api\/image-generator"/gu)).toHaveLength(2);
    expect(page.match(/await readImageResponse\(res\)/gu)).toHaveLength(2);
    expect(page.match(/setError\(msg\)/gu)).toHaveLength(2);
    expect(page).toContain("{error}");
  });

  it("서버가 준 이유를 쓰고, 이유가 없어도 사람 말로 알려준다", async () => {
    await expect(readImageResponse(Response.json({ ok: false, error: "한도를 넘었어요" }, { status: 500 }))).rejects.toThrow("한도를 넘었어요");
    await expect(readImageResponse(new Response("<html>", { status: 504 }))).rejects.toThrow("너무 오래 걸려");
    await expect(readImageResponse(new Response("Not Found", { status: 404 }))).rejects.toThrow("이미지를 만들지 못했어요");
    await expect(readImageResponse(Response.json({ ok: true, images: [] }))).rejects.toThrow("만들어진 이미지가 없어요");
    await expect(readImageResponse(Response.json({ ok: true, prompt: "p", images: ["a"] }))).resolves.toMatchObject({ images: ["a"] });
  });

  it("종료된 모델 대신 지금 쓸 수 있는 OpenAI 모델로 시안 4장, 정교화 2장을 만든다", async () => {
    vi.stubEnv("OPENAI_IMAGE_MODEL", "");
    const calls: Array<{ url: string; model: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string | FormData }) => {
      calls.push({ url, model: typeof init.body === "string" ? JSON.parse(init.body).model : init.body.get("model") });
      return Response.json({ data: [{ b64_json: "eA==" }] });
    });
    const { POST } = await import("@/app/api/image-generator/route");
    const send = async (body: object) => (await POST(new NextRequest("http://localhost/api/image-generator", { method: "POST", body: JSON.stringify(body) }))).json();
    const drafts = await send({ mode: "real" });
    expect(drafts).toMatchObject({ ok: true, prompt: "prompt" });
    expect(drafts.images).toHaveLength(4);
    expect((await send({ mode: "real", step: "refine", selectedImageUrl: drafts.images[0], refinementRequest: "밝게" })).images).toHaveLength(2);
    expect(calls.filter(({ url }) => url.endsWith("/generations"))).toHaveLength(4);
    expect(calls.filter(({ url }) => url.endsWith("/edits"))).toHaveLength(2);
    expect(new Set(calls.map(({ model }) => model))).toEqual(new Set(["gpt-image-2.6-flare"]));
  });

  it("로그인하지 않으면 이미지 생성 주소를 부를 수 없다", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { middleware } = await import("@/middleware");
    expect((await middleware(new NextRequest("http://localhost/api/image-generator", { method: "POST" }))).status).toBe(401);
  });
});
