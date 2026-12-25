import { mobileRequest } from "@/lib/olivia/mobile/request";

/** Mac Studio 작업을 취소한다. 촬영 폴더 작업이면 지금 돌고 있는 작업을 찾아 취소한다. NAS 원본은 바뀌지 않는다. */
export async function cancelPhotoJob(target: { jobId: string } | { projectId: string }) {
  let jobId = "jobId" in target ? target.jobId : "";
  if ("projectId" in target) {
    const { project } = await mobileRequest<{ project?: { job?: { id?: string } | null } }>(
      `/api/photo-storage/projects?projectId=${encodeURIComponent(target.projectId)}`, {}, "작업 상태를 읽지 못했어요.");
    jobId = project?.job?.id ?? "";
    if (!jobId) throw new Error("이미 끝났거나 취소할 작업이 없어요.");
  }
  await mobileRequest(`/api/remote-jobs?id=${encodeURIComponent(jobId)}`, { method: "DELETE" }, "작업을 취소하지 못했어요. 다시 눌러 주세요.");
}
