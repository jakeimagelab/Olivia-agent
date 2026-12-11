import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareQuoteCreateApproval } from "@/lib/olivia/v2/toolExecutors/quote";
import { requestClaudeMessages } from "@/lib/ai/claudeMessages";
import { HERMES_OFFLINE_NOTICE } from "@/lib/hermes/fallback";
import { readQuoteRequestWithAI } from "@/lib/quote/aiQuoteReader";
import { resolveDirectQuoteRequest } from "@/lib/olivia/v2/stream/directQuoteRequest";
import { buildQuoteDataFromParsedRequest } from "@/lib/quote/quoteRequestData";

const SIMPLE = "테스트안과 브랜드 촬영 견적서\n의료진프로필\n연출(진료/수술)\n서비스항목\n15초 영상(인테리어, 단체연출)\n총 금액 300만원, 부가세 별도\n선금/잔금 50/50";
const COMPLEX = `${SIMPLE}\n촬영일은 첫 수술 상담 일정이 끝나는 날로 정할 예정이에요`;
const JDCS = "JDCS 삼성전자(시흥) 인테리어 촬영 / 고객명 JDCS / 촬영일 12월 6일 / 촬영내용 인테리어 및 외관 촬영 / 촬영비 85만원 / 부가세별도 / 잔금 100%";
const READING = {
  clientName: "테스트안과", titleTopic: "브랜드 촬영", isEvent: false, contactName: null,
  phone: null, email: null, blankContact: true, shootDate: null,
  items: [
    { name: "의료진프로필", details: [], amount: null, quantity: 1, free: false },
    { name: "연출(진료/수술)", details: [], amount: null, quantity: 1, free: false },
    { name: "15초 영상(인테리어, 단체연출)", details: [], amount: 0, quantity: 1, free: true },
  ],
  fixedTotal: null, itemPricesHidden: false, vatIncluded: true, depositRate: null,
  discount: null, roundDownUnit: null, brandExplicit: null, unreadLines: [], uncertain: [],
};

describe("Hermes quote reader", () => {
  const request = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv("HERMES_BASE_URL", "https://hermes.example.test/");
    vi.stubEnv("HERMES_API_SECRET", "test-hermes-secret");
    vi.stubEnv("ANTHROPIC_API_KEY", "test-legacy-key");
    vi.stubEnv("OLIVIA_ALLOW_ANTHROPIC", "0");
    request.mockReset();
    vi.stubGlobal("fetch", request);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("총액·항목이 명확해도 Hermes로 먼저 판독하고 원문으로 검산한다", async () => {
    request.mockResolvedValue(Response.json({ content: JSON.stringify(READING) }));
    const prepared = await prepareQuoteCreateApproval({ requestText: SIMPLE, db: {} as never });
    expect(request.mock.calls.map(([url]) => url)).toEqual(["https://hermes.example.test/olivia/quote-reader"]);
    expect(prepared.readerEngine).toBe("hermes");
    expect(prepared.parsed).toMatchObject({ clientName: "테스트안과", fixedTotal: 3_000_000, taxMode: "separate", depositRate: 50, itemPricesHidden: true });
    expect(prepared.parsed.items[2]).toMatchObject({ name: "15초 영상(인테리어, 단체연출)", free: true, amount: 0 });
    expect(prepared.preview).toContain("공급가 3,000,000원 + 부가세 300,000원 = 합계 3,300,000원");
    expect(prepared.fallbackNotice).toBeNull();
  });

  it("복잡한 요청은 읽기 전용 Hermes로 보내고 원문의 금액 조건으로 검산한다", async () => {
    request.mockResolvedValue(Response.json({ content: JSON.stringify(READING), model: "gpt-6-astra" }));
    const prepared = await prepareQuoteCreateApproval({ requestText: COMPLEX, db: {} as never });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("https://hermes.example.test/olivia/quote-reader", expect.objectContaining({
      method: "POST", headers: { Authorization: "Bearer test-hermes-secret", "Content-Type": "application/json" }, redirect: "error",
    }));
    const body = JSON.parse(request.mock.calls[0]?.[1]?.body as string);
    expect(body.text).toBe(COMPLEX);
    expect(body.instructions).toContain("JSON 객체 하나");
    expect(prepared.parsed).toMatchObject({ fixedTotal: 3_000_000, taxMode: "separate", depositRate: 50 });
    expect(prepared.preview).toContain("합계 3,300,000원");
    expect(prepared.fallbackNotice).toBeNull();
  });

  it("Hermes 연결 실패에서도 원문 총액을 보존한다", async () => {
    request.mockRejectedValue(new Error("network unavailable"));
    const prepared = await prepareQuoteCreateApproval({ requestText: COMPLEX, db: {} as never });
    expect(prepared.fallbackNotice).toBe(HERMES_OFFLINE_NOTICE);
    expect(request.mock.calls.map(([url]) => url)).toEqual(["https://hermes.example.test/olivia/quote-reader", "https://hermes.example.test/health"]);
    expect(prepared.preview).toContain("합계 3,300,000원");
  });

  it.each(["hermes", "rules"] as const)("이름표 형식 JDCS 요청을 %s 경로로 판독하고 승인용 견적을 만든다", async (engine) => {
    vi.setSystemTime(new Date("2026-12-11T05:51:00Z"));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (engine === "hermes") {
      request.mockResolvedValue(Response.json({ model: "hermes-test-model", content: JSON.stringify({
        ...READING, clientName: "JDCS", titleTopic: "삼성전자(시흥) 인테리어 촬영", shootDate: "2026-12-06",
        items: [{ name: "인테리어 촬영", details: ["인테리어 및 외관 촬영"], amount: 850_000, quantity: 1, free: false }],
        vatIncluded: false, depositRate: 0,
      }) }));
    } else request.mockRejectedValue(new Error("network unavailable"));

    expect(resolveDirectQuoteRequest(JDCS, [])).toEqual({ kind: "create", requestText: JDCS, retry: false });
    const prepared = await prepareQuoteCreateApproval({ requestText: JDCS, db: {} as never });
    expect(prepared).toMatchObject({ brand: "jakeimage", readerEngine: engine, parsed: {
      clientName: "JDCS", shootDate: "2026-12-06", taxMode: "separate", depositRate: 0, unparsedLines: [],
      items: [{ name: "인테리어 촬영", amount: 850_000, quantity: 1 }],
    } });
    const quote = buildQuoteDataFromParsedRequest({ request: prepared.parsed, brand: prepared.brand });
    expect(quote).toMatchObject({ title: "JDCS 브랜드촬영(인테리어) 견적서", totals: {
      supplyAmount: 850_000, vat: 85_000, finalAmount: 935_000, depositAmount: 0, balanceAmount: 935_000,
    } });
    expect(prepared.preview).toContain("제이크이미지연구소");
    expect(prepared.preview).toContain("잔금 100%");
    expect(request.mock.calls[0][0]).toBe("https://hermes.example.test/olivia/quote-reader");
    const logger = engine === "hermes" ? info : warn;
    expect(logger).toHaveBeenCalledWith("[quote-reader]", expect.objectContaining(engine === "hermes"
      ? { engine, model: "hermes-test-model" }
      : { engine, reason: "HERMES_UNAVAILABLE", health: "offline" }));
  });

  it("판독 응답 형식이 틀려도 /health가 정상이면 Hermes 꺼짐으로 표시하지 않는다", async () => {
    request.mockResolvedValueOnce(Response.json({ content: '{"items":[]}' })).mockResolvedValueOnce(Response.json({ status: "ok" }));
    const prepared = await prepareQuoteCreateApproval({ requestText: JDCS, db: {} as never });
    expect(prepared.readerEngine).toBe("rules");
    expect(prepared.fallbackNotice).toContain("응답 형식 오류");
    expect(prepared.preview).not.toContain(HERMES_OFFLINE_NOTICE);
    expect(request.mock.calls.map(([url]) => url)).toEqual(["https://hermes.example.test/olivia/quote-reader", "https://hermes.example.test/health"]);
  });

  it("정상 응답에서 항목을 못 읽었으면 원문 줄을 그대로 인용하고 한 번만 묻는다", async () => {
    const text = "테스트안과 견적서\n- 신사옥 2층\n(별도 범위 미확정)";
    request.mockResolvedValue(Response.json({ content: JSON.stringify({
      ...READING, items: [], unreadLines: ["- 신사옥 2층", "(별도 범위 미확정)", "원문에 없는 문장"],
    }) }));
    const failure = await prepareQuoteCreateApproval({ requestText: text, db: {} as never }).catch((error: Error) => error.message);
    expect(failure).toBe("견적서의 촬영 항목을 확인하지 못했어요.\n못 읽은 원문\n> - 신사옥 2층\n> (별도 범위 미확정)\n어떤 촬영 항목으로 기재할까요?");
    expect(request).toHaveBeenCalledOnce();
  });

  it("Claude 키가 있어도 직접 호출은 명시적으로 켜야 한다", async () => {
    expect(() => requestClaudeMessages({}, { apiKey: "test-explicit-key" })).toThrow();
    expect(request).not.toHaveBeenCalled();
    vi.stubEnv("OLIVIA_ALLOW_ANTHROPIC", "1");
    request.mockResolvedValue(Response.json({ content: [] }));
    await requestClaudeMessages({});
    expect(request.mock.calls.map(([url]) => url)).toEqual(["https://api.anthropic.com/v1/messages"]);
  });

  it("시간 초과·HTTP 오류·형식이 잘못된 응답을 구분한다", async () => {
    const call = () => readQuoteRequestWithAI({ text: COMPLEX, today: "2026-11-26" });
    request.mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    await expect(call()).rejects.toMatchObject({ code: "TIMEOUT" });
    request.mockResolvedValueOnce(Response.json({}, { status: 429 }));
    await expect(call()).rejects.toMatchObject({ code: "API_ERROR(429)", status: 429 });
    request.mockResolvedValueOnce(Response.json({ content: '{"items":[]}' }));
    await expect(call()).rejects.toMatchObject({ code: "SCHEMA_ERROR" });
  });
});
