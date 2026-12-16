import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { buildTransactionStatementSnapshot } from "@/lib/quote/transactionStatementSnapshot";
import { TransactionStatementError, type TransactionStatement } from "@/lib/quote/transactionStatementStore";
import { newStatementReceiptToken } from "@/lib/quote/transactionStatementReceipt";
import { sendTransactionStatement } from "@/lib/quote/sendTransactionStatement";
import { GET as previewReceipt, PATCH as saveRecipient, POST as confirmReceipt } from "@/app/api/statement-receipts/[token]/route";
import { POST as createStatement } from "@/app/api/transaction-statements/route";
import { PATCH as saveDetails } from "@/app/api/transaction-statements/[id]/route";
import { saveStatementRegistration } from "@/lib/quote/transactionStatementRegistration";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({
  sendMail: vi.fn(),
  renderPdf: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("@/lib/mail/gmailTransport", () => ({
  gmailTransport: () => ({ user: "sender@example.test", client: { sendMail: mock.sendMail } }),
}));
vi.mock("@/lib/quote/renderTransactionStatementPdf", async (original) => ({
  ...await original<typeof import("@/lib/quote/renderTransactionStatementPdf")>(),
  renderTransactionStatementPdf: mock.renderPdf,
}));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: mock.getDb }));

const id = "00000000-0000-4000-8000-000000000002";
const pdf = Buffer.from("%PDF-test");
const origin = "https://test.example";
const to = "recipient@example.test";
const subject = "테스트 거래명세서 발송";
const initialStatement: TransactionStatement = {
  id,
  statement_number: "TS-20261125-02",
  transaction_date: "2026-11-25",
  shoot_date: null,
  snapshot: buildTransactionStatementSnapshot({ quote_number: "PC-20261125-01", email: to, hospital_name: "테스트치과" }),
  status: "draft",
  pdf_path: null,
  confirmed_at: null,
  confirmed_by: null,
  updated_at: "2026-11-25T00:00:00.000Z",
};

function fakeDb() {
  const row: TransactionStatement & { receipt_token_hash?: string; send_attempt_id: string | null } =
    { ...initialStatement, send_attempt_id: null };
  const upload = vi.fn().mockResolvedValue({ error: null });
  const remove = vi.fn().mockResolvedValue({ error: null });
  const download = vi.fn().mockResolvedValue({ data: new Blob([new Uint8Array(pdf)]), error: null });
  const db = {
    from: vi.fn(() => {
      type Column = keyof typeof row;
      const filters: Array<() => boolean> = [];
      let patch: Partial<typeof row> | undefined;
      const execute = async () => {
        if (!filters.every((matches) => matches())) return { error: null, data: null };
        return { error: null, data: { ...Object.assign(row, patch) } };
      };
      return {
        select() { return this; },
        update(value: Partial<typeof row>) { patch = value; return this; },
        eq(column: Column, value: unknown) { filters.push(() => row[column] === value); return this; },
        is(column: Column, value: unknown) { return this.eq(column, value); },
        in(column: Column, values: unknown[]) { filters.push(() => values.includes(row[column])); return this; },
        maybeSingle: execute,
        then: (resolve: (value: unknown) => void) => execute().then(resolve),
      };
    }),
    storage: { from: vi.fn(() => ({ upload, remove, download })) },
  } as unknown as SupabaseClient;
  mock.getDb.mockReturnValue(db);
  return { db, row, upload, remove, download };
}

afterEach(() => vi.resetAllMocks());

describe("거래명세서 발송·수신확인", () => {
  it("비로그인 생성 요청은 DB 접근 전에 막는다", async () => {
    const response = await createStatement(new NextRequest(`${origin}/api/transaction-statements`, { method: "POST" }));
    expect(response.status).toBe(401);
    expect(mock.getDb).not.toHaveBeenCalled();
  });

  it("발송 확인값을 받기 전에는 메일을 보내지 않는다", async () => {
    const { db, row } = fakeDb();
    await expect(sendTransactionStatement(id, { to, subject, confirmed: false }, origin, db)).rejects.toMatchObject({ status: 400 });
    expect(mock.sendMail).not.toHaveBeenCalled();
    expect(row.status).toBe("draft");
  });

  it("PDF를 첨부하고 수신 링크를 발송한 뒤 상태를 기록한다", async () => {
    const { db, row, upload } = fakeDb();
    mock.renderPdf.mockResolvedValue(pdf);
    mock.sendMail.mockImplementation(async () => { expect(row.status).toBe("draft"); });
    const result = await sendTransactionStatement(id, { to, subject, confirmed: true }, origin, db);
    expect(mock.renderPdf).toHaveBeenCalledWith(expect.objectContaining({ id }), true);
    expect(upload).toHaveBeenCalledWith(`${id}/sent.pdf`, pdf, expect.objectContaining({ contentType: "application/pdf" }));
    expect(mock.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to, subject,
      text: expect.stringMatching(/\/client-portal\/transaction-statement\/[\w-]{43}/),
      attachments: [{ filename: "TS-20261125-02.pdf", content: pdf, contentType: "application/pdf" }],
    }));
    expect(row).toMatchObject({ status: "sent", sent_at: result.sentAt, send_attempt_id: null });
    expect(row.receipt_token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("직인이 없거나 SMTP 실패 시 발송 대기를 유지하고 재시도를 허용한다", async () => {
    const { db, row } = fakeDb();
    mock.renderPdf.mockRejectedValueOnce(new TransactionStatementError("공급자 직인 파일을 등록한 후 발송할 수 있습니다.", 422));
    await expect(sendTransactionStatement(id, { to, subject, confirmed: true }, origin, db)).rejects.toMatchObject({ status: 422 });
    expect(mock.sendMail).not.toHaveBeenCalled();
    mock.renderPdf.mockResolvedValue(pdf);
    mock.sendMail.mockRejectedValueOnce(new Error("SMTP rejected"));
    await expect(sendTransactionStatement(id, { to, subject, confirmed: true }, origin, db)).rejects.toMatchObject({ status: 502 });
    expect(row).toMatchObject({ status: "draft", send_attempt_id: null });
  });

  it("다른 토큰은 막고 첫 확인자의 이름과 시각을 보존한다", async () => {
    const { row } = fakeDb();
    const receipt = newStatementReceiptToken();
    row.receipt_token_hash = receipt.hash;
    row.status = "sent";
    const submit = async (token: string, name: string) => confirmReceipt(
      new Request(`${origin}/api/statement-receipts/${token}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect((await submit(newStatementReceiptToken().token, "다른 사람")).status).toBe(404);
    const first = await (await submit(receipt.token, "첫 확인자")).json();
    const second = await (await submit(receipt.token, "다른 이름")).json();
    expect(first).toMatchObject({ ok: true, confirmedBy: "첫 확인자", confirmedAt: expect.any(String) });
    expect(second).toEqual(first);
    expect(row.status).toBe("confirmed");
  });

  it("서명 요청은 이름만으로 처리되지 않고 손서명이 들어간 PDF를 한 번 저장한다", async () => {
    const { db, row, upload } = fakeDb();
    mock.renderPdf.mockResolvedValue(pdf);
    await sendTransactionStatement(id, { to, subject, confirmed: true, mode: "sign", updatedAt: row.updated_at }, origin, db);
    const text: string = mock.sendMail.mock.calls[0][0].text;
    expect(text).toContain("이름과 서명을 남겨 주세요");
    expect(row.receipt_mode).toBe("sign");
    const token = text.match(/transaction-statement\/([\w-]{43})/)![1];
    const submit = (body: Record<string, unknown>) => confirmReceipt(new Request(`${origin}/api/statement-receipts/${token}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ token }) });
    expect((await submit({ name: "고객", acknowledged: true })).status).toBe(400);
    expect(row.status).toBe("sent");
    const png = await sharp({ create: { width: 60, height: 20, channels: 3, background: "#182a24" } }).png().toBuffer();
    const signatureDataUrl = `data:image/png;base64,${png.toString("base64")}`;
    const signed = await (await submit({ name: "고객", acknowledged: true, signatureDataUrl })).json();
    expect(signed).toMatchObject({ ok: true, confirmedBy: "고객", signed: true });
    expect(mock.renderPdf).toHaveBeenLastCalledWith(expect.objectContaining({ status: "confirmed", confirmed_by: "고객" }), true, signatureDataUrl);
    expect(row.signed_pdf_path).toMatch(/\/signed\/[a-f\d-]+\.pdf$/);
    expect(upload).toHaveBeenLastCalledWith(row.signed_pdf_path, pdf, { contentType: "application/pdf", upsert: false });
    expect(await (await submit({ name: "다른 이름", acknowledged: true, signatureDataUrl })).json()).toEqual(signed);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  function sentReceipt(row: TransactionStatement & { receipt_token_hash?: string }) {
    const receipt = newStatementReceiptToken();
    Object.assign(row, {
      status: "sent", receipt_token_hash: receipt.hash, pdf_path: `${id}/sent.pdf`, signed_pdf_path: null,
    });
    return receipt.token;
  }

  it("서명 화면에 해당 버전의 보관 PDF를 보내고 변경 전 버전은 보여주지 않는다", async () => {
    const { row, download } = fakeDb();
    const token = sentReceipt(row);
    const version = row.updated_at!;
    const url = `${origin}/api/statement-receipts/${token}?revision=${encodeURIComponent(version)}`;
    const context = { params: Promise.resolve({ token }) };

    const preview = await previewReceipt(new Request(url), context);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("application/pdf");
    expect(await preview.text()).toBe(pdf.toString());
    expect(download).toHaveBeenCalledExactlyOnceWith(row.pdf_path);

    row.updated_at = "2026-11-25T00:01:00.000Z";
    expect((await previewReceipt(new Request(url), context)).status).toBe(409);
    expect(download).toHaveBeenCalledTimes(1);
  });

  function recipientRequest(token: string, recipient: Record<string, unknown>, updatedAt: string | undefined) {
    return saveRecipient(new Request(`${origin}/api/statement-receipts/${token}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recipient, updatedAt }),
    }), { params: Promise.resolve({ token }) });
  }

  it("수신자가 입력한 사업자 정보로 PDF를 갱신하고 공급자·연락처·원본을 보존한다", async () => {
    const { row, upload, remove } = fakeDb();
    const token = sentReceipt(row);
    row.business_details = {
      supplier: { name: "테스트 공급자" },
      recipient: { name: "기존 상호", email: to, phone: "02-555-5555", managerName: "기존 담당자" },
    };
    mock.renderPdf.mockResolvedValue(pdf);

    const response = await recipientRequest(token, { name: "  새 상호  ", businessNumber: "123-45-67890" }, row.updated_at);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      ok: true, recipient: {
        name: "새 상호", businessNumber: "123-45-67890", representative: "", address: "", businessCategory: "", businessItem: "",
      },
      updatedAt: row.updated_at,
    });
    expect(row.business_details).toMatchObject({
      supplier: { name: "테스트 공급자" },
      recipient: { name: "새 상호", businessNumber: "123-45-67890", email: to, phone: "02-555-5555", managerName: "기존 담당자" },
    });
    expect(row.pdf_path).toMatch(/\/recipient\/[a-f\d-]+\.pdf$/);
    expect(mock.renderPdf).toHaveBeenCalledWith(expect.objectContaining({ business_details: row.business_details }), true);
    expect(upload).toHaveBeenCalledWith(row.pdf_path, pdf, { contentType: "application/pdf", upsert: false });
    expect(remove).not.toHaveBeenCalled();
  });

  it("수신자가 연락처를 바꾸거나 완료된 명세서의 사업자 정보를 수정할 수 없다", async () => {
    const { row, upload } = fakeDb();
    const token = sentReceipt(row);
    expect((await recipientRequest(token, { name: "업체", email: "other@example.test" }, row.updated_at)).status).toBe(400);
    expect((await recipientRequest(newStatementReceiptToken().token, { name: "업체" }, row.updated_at)).status).toBe(404);
    row.status = "confirmed";
    expect((await recipientRequest(token, { name: "업체" }, row.updated_at)).status).toBe(409);
    expect(upload).not.toHaveBeenCalled();
    expect(mock.renderPdf).not.toHaveBeenCalled();
  });

  it("정보 수정 중 수신확인이 완료되면 기존 PDF를 지키고 임시 파일을 정리한다", async () => {
    const { row, upload, remove } = fakeDb();
    const token = sentReceipt(row);
    const originalPath = row.pdf_path;
    mock.renderPdf.mockImplementationOnce(async () => {
      row.status = "confirmed";
      return pdf;
    });
    expect((await recipientRequest(token, { name: "업체" }, row.updated_at)).status).toBe(409);
    expect(row.pdf_path).toBe(originalPath);
    expect(row.business_details).toBeUndefined();
    expect(remove).toHaveBeenCalledWith([upload.mock.calls[0][0]]);
  });

  it("사업자 정보 변경 전 버전의 수신확인을 막고 최신 버전을 허용한다", async () => {
    const { row } = fakeDb();
    const token = sentReceipt(row);
    const before = row.updated_at;
    mock.renderPdf.mockResolvedValue(pdf);
    await recipientRequest(token, { name: "다시 확인할 업체" }, before);
    const submit = (updatedAt: string | undefined) => confirmReceipt(new Request(`${origin}/api/statement-receipts/${token}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "고객", updatedAt }),
    }), { params: Promise.resolve({ token }) });
    expect((await submit(before)).status).toBe(409);
    expect((await submit(undefined)).status).toBe(409);
    expect(row.status).toBe("sent");
    expect((await submit(row.updated_at)).status).toBe(200);
    expect(row.status).toBe("confirmed");
  });

  it("관리자 작성 화면은 사업자 정보만 저장하고 발송 후에는 수정을 제한한다", async () => {
    const { row } = fakeDb();
    const request = () => new NextRequest(`${origin}/api/transaction-statements/${id}`, {
      method: "PATCH", headers: { Cookie: "pc_admin_session=active", "Content-Type": "application/json" },
      body: JSON.stringify({ updatedAt: row.updated_at, businessDetails: { supplier: { name: "공급 업체" }, recipient: { businessNumber: "123-45-67890" } } }),
    });
    const params = { params: Promise.resolve({ id }) };
    const snapshot = structuredClone(row.snapshot);
    const result = await (await saveDetails(request(), params)).json();
    expect(result.statement.businessDetails).toMatchObject({ supplier: { name: "공급 업체" }, recipient: { businessNumber: "123-45-67890" } });
    expect(row.snapshot).toEqual(snapshot);
    row.status = "sent";
    expect((await saveDetails(request(), params)).status).toBe(409);
  });

  it("등록증은 명세서별 비공개 경로에 저장하고 잘못된 형식은 등록하지 않는다", async () => {
    const { db, row, upload } = fakeDb();
    const invalid = new File(["not a PDF"], "등록증.pdf", { type: "application/pdf" });
    await expect(saveStatementRegistration(row, "recipient", invalid, db)).rejects.toMatchObject({ status: 400 });
    const valid = new File(["%PDF-1.7\nsynthetic"], "등록증.pdf", { type: "application/pdf" });
    const saved = await saveStatementRegistration(row, "recipient", valid, db);
    expect(saved.registration_documents?.recipient).toMatchObject({ name: "등록증.pdf", path: expect.stringContaining(`${id}/registration/recipient-`) });
    expect(upload).toHaveBeenCalledTimes(1);
  });
});
