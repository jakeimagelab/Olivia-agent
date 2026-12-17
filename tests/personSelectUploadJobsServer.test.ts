import { expect, it, vi } from "vitest";
import { getSupabaseAdmin } from "@/lib/supabase";
import { refreshPersonSelectUploadJob } from "@/lib/person-select/uploadJobsServer";

vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));

it("keeps an upload canceled when a file checkpoint races with cancellation", async () => {
  const uploading = { status: "uploading", updated_at: "2026-12-17T01:00:00Z", total_count: 2, started_at: null, completed_at: null };
  const canceled = { ...uploading, status: "canceled", updated_at: "2026-12-17T01:00:01Z", completed_at: "2026-12-17T01:00:01Z" };
  const readJob = vi.fn()
    .mockResolvedValueOnce({ data: uploading, error: null })
    .mockResolvedValueOnce({ data: canceled, error: null });
  const readFiles = vi.fn()
    .mockResolvedValueOnce({ data: [{ status: "uploading" }, { status: "pending" }], error: null })
    .mockResolvedValueOnce({ data: [{ status: "completed" }, { status: "canceled" }], error: null });
  const applyUpdate = vi.fn()
    .mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValueOnce({ data: { status: "canceled", success_count: 1 }, error: null });
  const write = { eq: vi.fn().mockReturnThis(), select: () => ({ maybeSingle: applyUpdate }) };
  const update = vi.fn(() => write);
  const db = {
    from: (table: string) => table === "person_select_upload_jobs"
      ? { select: () => ({ eq: () => ({ maybeSingle: readJob }) }), update }
      : { select: () => ({ eq: readFiles }) },
  };
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as ReturnType<typeof getSupabaseAdmin>);

  await expect(refreshPersonSelectUploadJob("upload-id")).resolves.toEqual({ status: "canceled", success_count: 1 });

  expect(write.eq.mock.calls).toEqual([
    ["id", "upload-id"], ["status", "uploading"], ["updated_at", uploading.updated_at],
    ["id", "upload-id"], ["status", "canceled"], ["updated_at", canceled.updated_at],
  ]);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: "canceled", success_count: 1, pending_count: 0 }));
});
