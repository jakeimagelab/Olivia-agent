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
      : { select: () => ({ eq: () => ({ order: () => ({ range: readFiles }) }) }) },
  };
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as ReturnType<typeof getSupabaseAdmin>);

  await expect(refreshPersonSelectUploadJob("upload-id")).resolves.toEqual({ status: "canceled", success_count: 1 });

  expect(write.eq.mock.calls).toEqual([
    ["id", "upload-id"], ["status", "uploading"], ["updated_at", uploading.updated_at],
    ["id", "upload-id"], ["status", "canceled"], ["updated_at", canceled.updated_at],
  ]);
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: "canceled", success_count: 1, pending_count: 0 }));
});

it("counts every file in a multi-folder job beyond the first 1,000 rows", async () => {
  const job = { status: "uploading", total_count: 1001, updated_at: "2026-12-17T01:00:00Z" };
  const range = vi.fn()
    .mockResolvedValueOnce({ data: Array.from({ length: 1000 }, () => ({ status: "completed" })), error: null })
    .mockResolvedValueOnce({ data: [{ status: "completed" }], error: null });
  const update = vi.fn((patch) => ({ eq: vi.fn().mockReturnThis(), select: () => ({ maybeSingle: async () => ({ data: patch, error: null }) }) }));
  const db = {
    from: (table: string) => table === "person_select_upload_jobs"
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: job, error: null }) }) }), update }
      : { select: () => ({ eq: () => ({ order: () => ({ range }) }) }) },
  };
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as ReturnType<typeof getSupabaseAdmin>);
  await expect(refreshPersonSelectUploadJob("large")).resolves.toMatchObject({ status: "completed", success_count: 1001 });
  expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
});

it("keeps unregistered files pending when a partial manifest is paused and resumed", async () => {
  const job = { status: "paused", total_count: 5000, updated_at: "2026-12-17T01:00:00Z" };
  const range = vi.fn().mockResolvedValue({ data: [{ status: "completed" }, { status: "failed" }], error: null });
  const update = vi.fn((patch) => ({ eq: vi.fn().mockReturnThis(), select: () => ({ maybeSingle: async () => ({ data: patch, error: null }) }) }));
  const db = {
    from: (table: string) => table === "person_select_upload_jobs"
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: job, error: null }) }) }), update }
      : { select: () => ({ eq: () => ({ order: () => ({ range }) }) }) },
  };
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as ReturnType<typeof getSupabaseAdmin>);
  await expect(refreshPersonSelectUploadJob("partial", { keepStatus: "queued" })).resolves.toMatchObject({
    status: "queued", success_count: 1, failed_count: 1, pending_count: 4998,
  });
});
