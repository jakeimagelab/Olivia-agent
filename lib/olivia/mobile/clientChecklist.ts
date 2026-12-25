import type { WorkflowChecksState } from "@/lib/workflowChecks";

export type ClientStepId = "quote" | "contract" | "conti" | "shoot" | "sort" | "select" | "raw" | "retouch" | "deliver" | "reward";
export type ClientStep = {
  id: ClientStepId;
  label: string;
  state: "done" | "now" | "todo";
  at?: string;
  /** 대표님이 직접 끝낼 수 있는 체크. 없으면 근거가 되는 작업에서 자동으로 체크된다. */
  manual?: { key: string; label: string };
  hint?: string;
};

type Source = {
  checks?: WorkflowChecksState | null;
  resourceIds?: { quote?: string | null; contract?: string | null; conti?: string | null } | null;
  resourceMeta?: { quote?: { isApproved?: boolean } | null; contract?: { signed?: boolean; createdAt?: string | null } | null } | null;
};

const STEPS: ReadonlyArray<Omit<ClientStep, "state" | "at"> & { keys: string[] }> = [
  { id: "quote", label: "견적서 승인", keys: ["quote_approved"], hint: "견적서가 승인되면 자동으로 체크돼요" },
  { id: "contract", label: "계약서", keys: ["contract_signed", "contract_exists"], hint: "계약서를 만들면 자동으로 체크돼요" },
  { id: "conti", label: "콘티 공유", keys: ["conti_shared", "conti_made", "conti_exists"], manual: { key: "conti_shared", label: "이미 했음" } },
  { id: "shoot", label: "촬영", keys: ["shot", "original_link_exists"], manual: { key: "shot", label: "촬영 끝남" } },
  { id: "sort", label: "JPG정리·분류 확인", keys: ["sort_approved"], manual: { key: "sort_approved", label: "이미 했음" } },
  { id: "select", label: "고객 사진 셀렉", keys: ["client_selected"], hint: "고객이 사진을 고르면 자동으로 체크돼요" },
  { id: "raw", label: "RAW 복사", keys: ["raw_approved"], manual: { key: "raw_approved", label: "이미 했음" } },
  { id: "retouch", label: "보정", keys: ["retouched"], manual: { key: "retouched", label: "보정 끝남" } },
  { id: "deliver", label: "완료사진 전달", keys: ["final_delivered"], hint: "완료사진 갤러리를 전달하면 자동으로 체크돼요" },
  { id: "reward", label: "피드백·리워드", keys: ["reward"], hint: "후기가 등록되면 자동으로 체크돼요" },
];

/** PC와 같은 촬영 건 체크와 문서에서 10줄을 계산한다. 이미 만든 문서는 체크된 것으로 본다. */
export function clientChecklist({ checks, resourceIds, resourceMeta }: Source): ClientStep[] {
  const made: Partial<Record<ClientStepId, boolean>> = {
    quote: Boolean(resourceMeta?.quote?.isApproved || resourceIds?.contract),
    contract: Boolean(resourceIds?.contract),
    conti: Boolean(resourceIds?.conti),
  };
  const steps = STEPS.map(({ keys, ...step }) => {
    const key = keys.find((name) => checks?.[name]?.done);
    const done = Boolean(key || made[step.id]);
    return { ...step, done, at: (key && checks?.[key]?.at) || (done && step.id === "contract" ? resourceMeta?.contract?.createdAt : undefined) || undefined };
  });
  // 건너뛴 줄이 있어도 가장 뒤에 끝난 일의 다음 줄이 지금 할 일이다.
  const last = steps.reduce((found, step, index) => step.done ? index : found, -1);
  const after = steps.findIndex((step, index) => index > last && !step.done);
  const now = after >= 0 ? after : steps.findIndex(({ done }) => !done);
  return steps.map(({ done, ...step }, index) => ({ ...step, state: done ? "done" : index === now ? "now" : "todo" }));
}
