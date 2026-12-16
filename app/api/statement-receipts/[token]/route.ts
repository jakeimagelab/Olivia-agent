import { confirmTransactionStatement } from "@/lib/quote/confirmTransactionStatement";
import { statementPdfResponse } from "@/lib/quote/renderTransactionStatementPdf";
import { updateStatementReceiptRecipient } from "@/lib/quote/updateStatementReceiptRecipient";
import { statementReceiptTokenHash } from "@/lib/quote/transactionStatementReceipt";
import { loadStatementByReceiptHash, statementErrorResponse, TransactionStatementError } from "@/lib/quote/transactionStatementStore";

export const runtime = "nodejs";
export const maxDuration = 60;
const privateHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
type Context = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const hash = statementReceiptTokenHash((await params).token);
    const statement = hash ? await loadStatementByReceiptHash(hash) : null;
    if (!statement) throw new TransactionStatementError("거래명세서 확인 링크가 유효하지 않습니다.", 404);
    const query = new URL(request.url).searchParams;
    const revision = query.get("revision");
    if (revision !== null && revision !== statement.updated_at) {
      throw new TransactionStatementError("거래명세서가 변경됐습니다. 화면을 새로고침해 주세요.", 409);
    }
    return await statementPdfResponse(statement, query.get("download") === "1");
  } catch (error) {
    return statementErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim().replace(/\s+/gu, " ") : "";
  if (!name || name.length > 80) {
    return Response.json({ ok: false, error: "확인하신 분의 이름을 80자 이내로 입력해 주세요." }, { status: 400 });
  }
  try {
    const hash = statementReceiptTokenHash((await params).token);
    if (!hash) throw new TransactionStatementError("거래명세서 확인 링크가 유효하지 않습니다.", 404);
    const receipt = await confirmTransactionStatement(hash, {
      name, signatureDataUrl: body?.signatureDataUrl, acknowledged: body?.acknowledged, updatedAt: body?.updatedAt,
    });
    return Response.json({ ok: true, ...receipt });
  } catch (error) {
    return statementErrorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    const hash = statementReceiptTokenHash((await params).token);
    if (!hash) throw new TransactionStatementError("거래명세서 확인 링크가 유효하지 않습니다.", 404);
    if (Number(request.headers.get("content-length")) > 16_384) {
      throw new TransactionStatementError("사업자 정보가 너무 깁니다.", 413);
    }
    const body = await request.json().catch(() => null);
    const saved = await updateStatementReceiptRecipient(hash, { recipient: body?.recipient, updatedAt: body?.updatedAt });
    return Response.json({ ok: true, ...saved }, { headers: privateHeaders });
  } catch (error) {
    return statementErrorResponse(error);
  }
}
