export type PendingApproval = {
  id: string;
  title?: string | null;
  approval_type?: string | null;
  related_type?: string | null;
  related_id?: string | null;
  workflow_run_id?: string | null;
  workflow_step_key?: string | null;
};

const KIND: Record<string, string> = { quote: "quote", contract: "contract", storyboard: "conti" };

/** 지금 보고 있는 문서의 승인 대기만 찾는다. 다른 문서의 승인을 여기서 누르게 하지 않는다. */
export function approvalForDocument(approvals: PendingApproval[], document: { type: string; id: string; workflowRunId?: string }) {
  const kind = KIND[document.type];
  return approvals.find(({ related_id }) => related_id === document.id)
    ?? (kind && document.workflowRunId ? approvals.find((approval) => approval.workflow_run_id === document.workflowRunId
      && (approval.approval_type === kind || approval.workflow_step_key === kind)) : undefined)
    ?? null;
}
