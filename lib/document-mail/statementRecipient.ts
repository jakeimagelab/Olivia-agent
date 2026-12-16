import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderTransactionStatementPdf } from "@/lib/quote/renderTransactionStatementPdf";
import {
  resolveStatementBusinessDetails, STATEMENT_RECIPIENT_BUSINESS_FIELDS, statementRecipientBusiness, validateStatementRecipientInput,
} from "@/lib/quote/transactionStatementDetails";
import { loadTransactionStatement, TransactionStatementError } from "@/lib/quote/transactionStatementStore";
import {
  DOCUMENT_MAIL_BUCKET, DocumentMailError, loadReceivedDocuments, type DocumentMailDelivery,
} from "./repository";

export async function loadEditableBundleStatement(db: SupabaseClient, delivery: DocumentMailDelivery) {
  const document = delivery.documents.find(({ kind }) => kind === "statement");
  if (!document || !delivery.statement_id) return null;
  const statement = await loadTransactionStatement(delivery.statement_id, db);
  if (!statement || statement.status !== "draft" || statement.send_attempt_id || statement.signed_pdf_path || !statement.updated_at) return null;
  const matchesArchive = document.sourceVersion != null
    ? document.sourceVersion === statement.updated_at
    : Date.parse(statement.updated_at) <= Date.parse(delivery.created_at);
  if (!matchesArchive) return null;
  return { document, statement, updatedAt: statement.updated_at };
}

const staleMessage = "거래명세서가 변경되었습니다. 새로고침 후 최신 내용을 확인해 주세요.";

export async function saveBundleStatementRecipient(
  db: SupabaseClient,
  token: string,
  input: { recipient?: unknown; updatedAt?: unknown },
) {
  const patch = validateStatementRecipientInput(input.recipient);
  if (!patch || typeof input.updatedAt !== "string" || !input.updatedAt) {
    throw new DocumentMailError("사업자 정보를 확인해 주세요.");
  }
  const delivery = await loadReceivedDocuments(db, token);
  if (!delivery) throw new DocumentMailError("문서를 찾을 수 없습니다. 메일 링크를 확인해 주세요.", 404);
  const target = await loadEditableBundleStatement(db, delivery);
  if (!target || target.updatedAt !== input.updatedAt) throw new DocumentMailError(staleMessage, 409);

  const { document, statement, updatedAt } = target;
  const currentRecipient = resolveStatementBusinessDetails(statement.snapshot, statement.business_details).recipient;
  const recipient = { ...currentRecipient, ...patch };
  if (STATEMENT_RECIPIENT_BUSINESS_FIELDS.every(({ key }) => currentRecipient[key] === recipient[key])) {
    return { recipient: statementRecipientBusiness(recipient), updatedAt };
  }

  const businessDetails = { ...statement.business_details, recipient };
  const pdf = await renderTransactionStatementPdf({ ...statement, business_details: businessDetails }, true)
    .catch((error: unknown) => {
      if (error instanceof TransactionStatementError) throw new DocumentMailError(error.message, error.status);
      throw error;
    });
  const bucket = db.storage.from(DOCUMENT_MAIL_BUCKET);
  const path = `${delivery.id}/statement-recipient-${randomUUID()}.pdf`;
  const { error: uploadError } = await bucket.upload(path, pdf, { contentType: "application/pdf", upsert: false });
  if (uploadError) throw new DocumentMailError("수정한 거래명세서 PDF를 저장하지 못했습니다.", 502);

  const { data, error } = await db.rpc("save_document_mail_statement_recipient", {
    p_delivery_id: delivery.id,
    p_token_hash: delivery.token_hash,
    p_statement_id: statement.id,
    p_expected_version: updatedAt,
    p_expected_pdf_path: document.path,
    p_recipient: recipient,
    p_new_pdf_path: path,
  });
  if (error) {
    if (["PT400", "PT404", "PT409", "PGRST202"].includes(error.code)) {
      const cleanup = await bucket.remove([path]);
      if (cleanup.error) console.error("[document-mail] replaced statement PDF cleanup failed", cleanup.error.name);
    }
    if (error.code === "PT409") throw new DocumentMailError(staleMessage, 409);
    if (error.code === "PT404") throw new DocumentMailError("문서를 찾을 수 없습니다. 메일 링크를 확인해 주세요.", 404);
    if (error.code === "PGRST202") throw new DocumentMailError("사업자 정보 저장을 준비 중입니다. 담당자에게 문의해 주세요.", 503);
    if (error.code === "PT400") throw new DocumentMailError("사업자 정보를 확인해 주세요.");
    throw error;
  }
  if (typeof data !== "string") throw new DocumentMailError("저장된 거래명세서 버전을 확인하지 못했습니다.", 500);
  return { recipient: statementRecipientBusiness(recipient), updatedAt: data };
}
