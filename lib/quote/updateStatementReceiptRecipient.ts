import { randomUUID } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase";
import { renderTransactionStatementPdf } from "./renderTransactionStatementPdf";
import {
  resolveStatementBusinessDetails, STATEMENT_RECIPIENT_BUSINESS_FIELDS, statementRecipientBusiness, validateStatementRecipientInput,
} from "./transactionStatementDetails";
import { loadStatementByReceiptHash, STATEMENT_BUCKET, TransactionStatementError } from "./transactionStatementStore";

export async function updateStatementReceiptRecipient(
  hash: string,
  input: { recipient: unknown; updatedAt: unknown },
  db = getSupabaseAdmin(),
) {
  const changes = validateStatementRecipientInput(input.recipient);
  if (!changes || typeof input.updatedAt !== "string") {
    throw new TransactionStatementError("입력한 사업자 정보를 확인해 주세요.", 400);
  }
  const statement = await loadStatementByReceiptHash(hash, db);
  if (!statement) throw new TransactionStatementError("거래명세서 확인 링크가 유효하지 않습니다.", 404);
  if (statement.status !== "sent" || statement.signed_pdf_path) {
    throw new TransactionStatementError("이미 수신확인 또는 서명이 완료됐습니다.", 409);
  }
  const revision = statement.updated_at;
  if (input.updatedAt !== revision) {
    throw new TransactionStatementError("거래명세서 정보가 변경됐습니다. 새로고침한 뒤 다시 확인해 주세요.", 409);
  }
  const previous = resolveStatementBusinessDetails(statement.snapshot, statement.business_details).recipient;
  const recipient = { ...previous, ...changes };
  if (STATEMENT_RECIPIENT_BUSINESS_FIELDS.every(({ key }) => previous[key] === recipient[key])) {
    return { recipient: statementRecipientBusiness(recipient), updatedAt: revision };
  }

  const businessDetails = { ...statement.business_details, recipient };
  const pdf = await renderTransactionStatementPdf({ ...statement, business_details: businessDetails }, true);
  const pdfPath = `${statement.id}/recipient/${randomUUID()}.pdf`;
  const bucket = db.storage.from(STATEMENT_BUCKET);
  const upload = await bucket.upload(pdfPath, pdf, { contentType: "application/pdf", upsert: false });
  if (upload.error) throw new TransactionStatementError("수정한 거래명세서 PDF를 저장하지 못했습니다.", 500);

  const updatedAt = new Date(Math.max(Date.now(), Date.parse(revision) + 1)).toISOString();
  const row = await db.from("transaction_statements")
    .update({ business_details: businessDetails, pdf_path: pdfPath, updated_at: updatedAt })
    .eq("id", statement.id).eq("receipt_token_hash", hash).eq("status", "sent")
    .is("signed_pdf_path", null).eq("updated_at", revision)
    .select("updated_at").maybeSingle<{ updated_at: string }>();
  if (row.data && !row.error) {
    return { recipient: statementRecipientBusiness(recipient), updatedAt: row.data.updated_at };
  }

  // A transport error can hide a committed update. Check the current path before removing the file.
  if (row.error) {
    const current = await loadStatementByReceiptHash(hash, db);
    if (current?.pdf_path === pdfPath) {
      return { recipient: statementRecipientBusiness(recipient), updatedAt: current.updated_at ?? updatedAt };
    }
  }
  const cleanup = await bucket.remove([pdfPath]);
  if (cleanup.error) console.error("[transaction-statements] recipient PDF cleanup failed", cleanup.error.name);
  if (row.error) throw new TransactionStatementError("사업자 정보를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.", 500);
  throw new TransactionStatementError("거래명세서 정보가 변경됐습니다. 새로고침한 뒤 다시 확인해 주세요.", 409);
}
