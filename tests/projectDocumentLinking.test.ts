import { describe, expect, it } from "vitest";
import { sameDocumentHospitalName } from "@/lib/clients/documentLinking";
import { quoteProjectDetails } from "@/lib/clients/documentWorkflow";
import { selectWorkspaceQuote } from "@/lib/clientWorkspace/quoteSelection";
import { deriveWorkflowPosition, effectiveWorkflowChecks, nextWorkflowCheck } from "@/lib/workflowChecks";

describe("촬영 건의 문서 연결과 증거", () => {
  it("공백, 표기 대소문자, 괄호를 비교하며 서로 다른 명시적 지점을 구분한다", () => {
    expect(sameDocumentHospitalName("서울 온안과 (본점)", "서울온안과")).toBe(true);
    expect(sameDocumentHospitalName("SEouL (ON) 안과", "seoul on안과")).toBe(true);
    expect(sameDocumentHospitalName("서울온안과".normalize("NFD"), "서울온안과")).toBe(true);
    expect(sameDocumentHospitalName("서울온안과(강남)", "서울온안과(분당)")).toBe(false);
    expect(sameDocumentHospitalName("서울온안과의원", "서울온안과병원")).toBe(false);
    expect(sameDocumentHospitalName("서울온안과", "서울온")).toBe(false);
  });

  it("승인된 견적을 인식하고 저장된 촬영일과 병원의 진료과를 읽는다", () => {
    expect(selectWorkspaceQuote(null, { id: "quote", status: "approved" }).meta?.isApproved).toBe(true);
    expect(quoteProjectDetails({ hospital_name: "서울온안과", shoot_date: "2026-12-10" }))
      .toEqual({ specialty: "안과", shootDate: "2026-12-10" });
    expect(quoteProjectDetails({ hospital_name: "검증 병원", form_state: { customer: { department: "정형외과", shootDate: "2026.12.16" } } }))
      .toEqual({ specialty: "정형외과", shootDate: "2026-12-16" });
  });

  it("콘티가 있으면 촬영 단계부터 안내하고 빠진 계약과 서명을 완료로 표시하지 않는다", () => {
    const stored = { quote_approved: { done: true }, conti_exists: { done: true } };
    const checks = effectiveWorkflowChecks({ checks: stored, currentStepKey: "shooting", status: "active" });
    expect(deriveWorkflowPosition(checks).currentStepKey).toBe("shooting");
    expect(nextWorkflowCheck(checks)?.key).toBe("shot");
    expect(checks.contract_exists).toBeUndefined();
    expect(checks.contract_signed).toBeUndefined();
    expect(checks.conti_shared).toBeUndefined();
    expect(nextWorkflowCheck({ ...checks, original_link_exists: { done: true } })?.key).toBe("payment");
  });
});
