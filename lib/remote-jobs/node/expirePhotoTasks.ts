import type { SupabaseClient } from "@supabase/supabase-js";
import { PHOTO_TASK_ACTIONS, PHOTO_TASK_EXPIRY_MS, PHOTO_TASK_EXPIRED_MESSAGE } from "../photoTaskQueue";

export async function expireQueuedPhotoTasks(db: SupabaseClient, options: { now?: Date; workerId?: string } = {}) {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - PHOTO_TASK_EXPIRY_MS).toISOString();
  const timestamp = now.toISOString();
  const query = db.from("remote_jobs")
    .update({ status: "CANCELED", message: PHOTO_TASK_EXPIRED_MESSAGE, completed_at: timestamp, updated_at: timestamp })
    .eq("status", "QUEUED").in("action", PHOTO_TASK_ACTIONS).lte("created_at", cutoff);
  const { error } = await (options.workerId ? query.eq("target_worker", options.workerId) : query);
  if (error) throw error;
}
