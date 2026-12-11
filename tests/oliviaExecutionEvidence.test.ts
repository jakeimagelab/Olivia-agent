import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildExecutedToolsContext,
  executedToolsFromMetadata,
  withExecutedToolsMetadata,
} from "@/lib/olivia/v2/executionEvidence";

describe("Olivia 실행 증거", () => {
  it("직전 턴의 작업 기록이 비어 있으면 처리 결과를 단정하지 않는다", () => {
    const context = buildExecutedToolsContext([
      { role: "assistant", metadata: { executedTools: [] } },
    ]);
    expect(context).toContain("<executed_tools>");
    expect(context).toContain("직전 턴의 처리 결과 기록을 찾지 못했습니다.");
  });

  it("기존 toolCalls도 정규화해 canonical executedTools로 저장한다", () => {
    const metadata = withExecutedToolsMetadata({
      toolCalls: [
        { name: "mcp_olivia_client.search", success: true },
        { toolName: "client_create", success: false },
      ],
    });
    expect(metadata.executedTools).toEqual([
      { name: "client_search", success: true },
      { name: "client_create", success: false },
    ]);
    expect(executedToolsFromMetadata(metadata)).toEqual(metadata.executedTools);
  });
});

describe("Olivia 양쪽 실행 경로의 도구 미호출 방어", () => {
  it("Hermes와 legacy가 같은 isToolExecutionMiss 판정을 사용한다", () => {
    const hermesSource = readFileSync("lib/olivia/v2/stream/hermesTurn.ts", "utf8");
    const legacySource = readFileSync("lib/olivia/v2/stream/legacyTurn.ts", "utf8");
    expect(hermesSource).toContain("isToolExecutionMiss({");
    expect(legacySource).toContain("isToolExecutionMiss({");
    expect(legacySource).toContain("도구를 호출하지 못해서 아무 작업도 하지 않았습니다");
  });

  it("legacy 응답은 화면 전송 전과 저장 전에 완료 주장 가드를 통과한다", () => {
    const legacySource = readFileSync("lib/olivia/v2/stream/legacyTurn.ts", "utf8");
    expect(legacySource).toContain("guardCompletionText(safeText, round)");
    expect(legacySource).toContain("guardCompletionText(roundText, round)");
    expect(legacySource).toContain('guardCompletionText(finalText, "final")');
    expect(legacySource).toContain("[olivia/completion-claim]");
  });

  it("구조화된 견적 원문은 고객 선택 질문보다 먼저 create_quote 경로로 보낸다", () => {
    const streamSource = readFileSync("lib/olivia/v2/stream/streamRoute.ts", "utf8");
    expect(streamSource).toContain("const directQuoteCandidate = isDirectQuoteCandidate(rawMessage)");
    expect(streamSource).toContain('!directQuoteCandidate && shouldRequireClientSelection');
    expect(streamSource).toContain('trustedClientProject.clientConflict && isClientScopedExecutionRequest(message)');
    expect(streamSource).toContain('if (directQuoteRequest.kind === "create")');
  });

  it("경고 배지는 확인된 결과를 보여주고, 근거가 없으면 확인이 필요하다고 표시한다", () => {
    const source = readFileSync("components/olivia-v2/OliviaConversation.tsx", "utf8");
    expect(source).toContain("verifiedWorkSummary={message.verifiedWorkSummary}");
    expect(source).toContain("처리 결과 확인 필요");
    expect(source).not.toContain("실행된 작업은 없습니다");
    expect(source).not.toContain("executedToolCount");
  });

  it("저장 검증 write 결과는 legacy 모델의 자유 문장보다 최종 답변에서 우선한다", () => {
    const legacySource = readFileSync("lib/olivia/v2/stream/legacyTurn.ts", "utf8");
    expect(legacySource).toContain("verifiedWriteConfirmation");
    expect(legacySource).toContain("execution.result.verification?.persisted === true");
    expect(legacySource).toContain("finalText = verifiedWriteConfirmation");
  });

  it("시스템 상태 팝업은 공통 진단 결과와 내 차례를 계층형으로 표시한다", () => {
    const source = readFileSync("components/olivia-os/StatusPanelButton.tsx", "utf8");
    const runtimeSource = readFileSync("components/olivia-os/OliviaRuntimeStatusProvider.tsx", "utf8");
    const partsSource = readFileSync("components/olivia-os/StatusPanelParts.tsx", "utf8");
    const routeSource = readFileSync("app/api/olivia-os/status-panel/route.ts", "utf8");
    expect(source).toContain("systemAttentionItems(data)");
    expect(source).toContain('label="내 차례"');
    expect(source).toContain("STATUS_PANEL_STORAGE_KEY");
    expect(source).toContain("StatusPanelErrorBoundary");
    expect(runtimeSource).toContain("normalizeStatusPanelData(await loadStatusPanelData(options))");
    expect(partsSource).toContain("export class StatusPanelErrorBoundary");
    expect(source).toContain("statusPanelActiveChip");
    expect(routeSource).toContain("collectSystemStatus({ db, now, includeSchemaChecks: false })");
  });
});
