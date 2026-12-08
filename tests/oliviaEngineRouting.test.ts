import { describe, expect, it, vi } from "vitest";
import {
  isDirectToolExecutionEnabled,
  resolveOliviaEngineRoute,
} from "@/lib/olivia/v2/engineRouting";
import { getOliviaAgentEngine } from "@/lib/hermes/client";
import { isToolExecutionMiss } from "@/lib/olivia/v2/executionIntent";

describe("Olivia Hermes-first 엔진 라우팅", () => {
  it("이전 직접 실행 플래그 값은 호환되게 읽는다", () => {
    expect(isDirectToolExecutionEnabled(undefined)).toBe(true);
    expect(isDirectToolExecutionEnabled("1")).toBe(true);
    expect(isDirectToolExecutionEnabled("0")).toBe(false);
  });

  it("채팅의 모델 해석은 이전 엔진 설정과 관계없이 Hermes를 사용한다", () => {
    vi.stubEnv("OLIVIA_AGENT_ENGINE", "legacy");
    try {
      expect(getOliviaAgentEngine()).toBe("hermes");
      expect(resolveOliviaEngineRoute({})).toMatchObject({
        requestedEngine: "hermes", actualEngine: "hermes", useHermes: true, reason: "conversation",
      });
    } finally { vi.unstubAllEnvs(); }
  });

  it("확정적 응답과 DB 조회는 모델 호출 전에 직접 처리한다", () => {
    expect(resolveOliviaEngineRoute({ deterministicAction: true }))
      .toMatchObject({ useHermes: false, reason: "deterministic_action" });
    expect(resolveOliviaEngineRoute({ databaseFastPath: true }))
      .toMatchObject({ useHermes: false, reason: "database_fast_path" });
  });

  it("도구 없이 불가/약속 답변을 내면 실행 근거가 없다고 판정한다", () => {
    expect(isToolExecutionMiss({
      message: "내일 3시 일정 등록해줘",
      responseText: "일정을 등록할게요.",
      toolCallCount: 0,
    })).toBe(true);
    expect(isToolExecutionMiss({
      message: "팝업 닫아줘",
      responseText: "화면을 바꾸는 기능이 연결되어 있지 않아요.",
      toolCallCount: 0,
    })).toBe(true);
    expect(isToolExecutionMiss({
      message: "내일 3시 일정 등록해줘",
      responseText: "일정을 등록했습니다.",
      toolCallCount: 1,
    })).toBe(false);
    expect(isToolExecutionMiss({
      message: "강남스마트치과의원 견적서 만들어줘",
      responseText: "견적서 생성 중 오류가 나서 아직 저장되지 않았어요.",
      toolCallCount: 0,
    })).toBe(true);
    expect(isToolExecutionMiss({
      message: "6일 10시 미팅, 6일 14시 사진촬영, 10일부터 14일까지 중국여행 등록",
      responseText: "일정을 등록하지 못했어요. 현재 이 대화에서는 일정 저장이 실행되지 않았습니다.",
      toolCallCount: 0,
    })).toBe(true);
  });
});
