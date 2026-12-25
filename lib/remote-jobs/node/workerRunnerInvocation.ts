import { NAS_RECONNECT_ACTION, SELF_CHECK_ACTION } from "@/lib/remote-jobs/internalActions";
import path from "node:path";
import { BRIDGE_FILE_ACTION } from "@/lib/photo-bridge/fileActions";
import {
  workerBooleanValue,
  workerNumberValue,
  workerStringArrayValue,
  workerStringValue,
  type WorkerJsonRecord,
} from "../workerPayload";

type WorkerJob = {
  action: string;
  payload: WorkerJsonRecord;
};

export type RunnerInvocation = {
  command: string;
  args: string[];
  cwd: string;
  killProcessGroup?: boolean;
  stdin?: string;
};

function isRecord(value: unknown): value is WorkerJsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function addString(args: string[], flag: string, value: string | undefined): void {
  if (value !== undefined) args.push(flag, value);
}

function addNumber(args: string[], flag: string, value: number | undefined): void {
  if (value !== undefined) args.push(flag, String(value));
}

function addBoolean(args: string[], flag: string, value: boolean | undefined): void {
  if (value !== undefined) args.push(flag, String(value));
}

function runner(repoRoot: string, scriptName: string, args: string[]): RunnerInvocation {
  return {
    command: process.execPath,
    args: ["--import", "tsx", path.join(repoRoot, "scripts", scriptName), ...args],
    cwd: repoRoot,
  };
}

function videoRunner(repoRoot: string, args: string[]): RunnerInvocation {
  const invocation = runner(repoRoot, "video-interview-runner.ts", args);
  if (process.platform !== "darwin") return { ...invocation, killProcessGroup: true };
  return {
    command: "/usr/bin/caffeinate",
    args: ["-i", invocation.command, ...invocation.args],
    cwd: invocation.cwd,
    killProcessGroup: true,
  };
}

/** 서버 job payload를 검증된 기존 runner CLI 인자로만 변환한다. */
export function createRunnerInvocation(job: WorkerJob, repoRoot: string): RunnerInvocation | null {
  const payload = job.payload;
  const args: string[] = [];

  switch (job.action) {
    case "PHOTO_SORT": {
      const sourceFolder = workerStringValue(payload, "source_folder");
      if (!sourceFolder) throw new Error("PHOTO_SORT에는 source_folder가 필요합니다.");
      addString(args, "--source-folder", sourceFolder);
      addString(args, "--department", workerStringValue(payload, "department"));
      addString(args, "--only", workerStringValue(payload, "only"));
      addNumber(args, "--gap-minutes", workerNumberValue(payload, "gap_minutes"));
      addString(args, "--classification-ui-mode", workerStringValue(payload, "classification_ui_mode"));
      addBoolean(args, "--fast-analyze-mode", workerBooleanValue(payload, "fast_analyze_mode"));
      addBoolean(args, "--department-logic-enabled", workerBooleanValue(payload, "department_logic_enabled"));
      addBoolean(args, "--ai-naming-enabled", workerBooleanValue(payload, "ai_naming_enabled"));
      addBoolean(args, "--quality-analysis-enabled", workerBooleanValue(payload, "quality_analysis_enabled"));
      addBoolean(args, "--profile-classification-enabled", workerBooleanValue(payload, "profile_classification_enabled"));
      const bridgePhotos = workerStringArrayValue(payload, "bridge_photo_paths");
      if (bridgePhotos) {
        args.push("--bridge-photo-paths-stdin");
        return { ...runner(repoRoot, "remote-photo-sort-runner.ts", args), stdin: JSON.stringify(bridgePhotos) };
      }
      return runner(repoRoot, "remote-photo-sort-runner.ts", args);
    }
    case "PHOTO_THUMBS": {
      addString(args, "--remote-path", workerStringValue(payload, "remote_path", true));
      addNumber(args, "--max-count", workerNumberValue(payload, "max_count"));
      addNumber(args, "--offset", workerNumberValue(payload, "offset"));
      addString(args, "--bridge-mode", workerStringValue(payload, "bridge_mode"));
      const paths = workerStringArrayValue(payload, "photo_paths");
      if (paths) args.push("--photo-paths-stdin");
      return { ...runner(repoRoot, "photo-thumbs-runner.ts", args), ...(paths ? { stdin: JSON.stringify(paths) } : {}) };
    }
    case "PHOTO_XMP_RATINGS": {
      addString(args, "--remote-path", workerStringValue(payload, "remote_path", true));
      addBoolean(args, "--bridge-jpg-only", workerBooleanValue(payload, "bridge_jpg_only"));
      const paths = workerStringArrayValue(payload, "photo_paths");
      if (paths) args.push("--photo-paths-stdin");
      return { ...runner(repoRoot, "photo-xmp-ratings-runner.ts", args), ...(paths ? { stdin: JSON.stringify(paths) } : {}) };
    }
    case "PHOTO_XMP_RATING_WRITE": {
      addString(args, "--remote-path", workerStringValue(payload, "remote_path", true));
      const files = workerStringArrayValue(payload, "file_names");
      if (!files?.length) throw new Error("PHOTO_XMP_RATING_WRITE에는 file_names가 필요합니다.");
      addString(args, "--file-names-json", JSON.stringify(files));
      addNumber(args, "--rating", workerNumberValue(payload, "rating"));
      return runner(repoRoot, "photo-xmp-rating-write-runner.ts", args);
    }
    case "PHOTO_PREPARE_SOURCE":
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      return runner(repoRoot, "photo-prepare-source-runner.ts", args);
    case "PHOTO_STAGE_JPG":
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      addString(args, "--destination-relative-path", workerStringValue(payload, "destination_relative_path"));
      return runner(repoRoot, "photo-stage-jpg-runner.ts", args);
    case "PHOTO_CLASSIFY_WORK":
      addString(args, "--work-relative-path", workerStringValue(payload, "work_relative_path", true));
      addString(args, "--only", workerStringValue(payload, "only"));
      addString(args, "--department", workerStringValue(payload, "department"));
      addNumber(args, "--gap-minutes", workerNumberValue(payload, "gap_minutes"));
      addString(args, "--classification-ui-mode", workerStringValue(payload, "classification_ui_mode"));
      addBoolean(args, "--fast-analyze-mode", workerBooleanValue(payload, "fast_analyze_mode"));
      addBoolean(args, "--department-logic-enabled", workerBooleanValue(payload, "department_logic_enabled"));
      addBoolean(args, "--ai-naming-enabled", workerBooleanValue(payload, "ai_naming_enabled"));
      addBoolean(args, "--quality-analysis-enabled", workerBooleanValue(payload, "quality_analysis_enabled"));
      addBoolean(args, "--profile-classification-enabled", workerBooleanValue(payload, "profile_classification_enabled"));
      addNumber(args, "--expected-jpg-count", workerNumberValue(payload, "expected_jpg_count"));
      addNumber(args, "--expected-jpg-bytes", workerNumberValue(payload, "expected_jpg_bytes"));
      return runner(repoRoot, "photo-classify-work-runner.ts", args);
    case "PHOTO_RAW_MATCH": {
      addString(args, "--project-relative-path", workerStringValue(payload, "project_relative_path", true));
      const selected = workerStringArrayValue(payload, "selected_file_names");
      if (selected) addString(args, "--selected-file-names-json", JSON.stringify(selected));
      return runner(repoRoot, "photo-raw-match-runner.ts", args);
    }
    case "PHOTO_RESIZE":
      addString(args, "--project-relative-path", workerStringValue(payload, "project_relative_path", true));
      addString(args, "--input-relative-path", workerStringValue(payload, "input_relative_path"));
      addNumber(args, "--long-edge", workerNumberValue(payload, "long_edge"));
      addNumber(args, "--quality", workerNumberValue(payload, "quality"));
      return runner(repoRoot, "photo-resize-runner.ts", args);
    case "PHOTO_AI_SELECT":
      addString(args, "--project-relative-path", workerStringValue(payload, "project_relative_path", true));
      addString(args, "--input-relative-path", workerStringValue(payload, "input_relative_path"));
      addBoolean(args, "--quality-filter", workerBooleanValue(payload, "quality_filter"));
      addNumber(args, "--blur-threshold", workerNumberValue(payload, "blur_threshold"));
      addNumber(args, "--dark-threshold", workerNumberValue(payload, "dark_threshold"));
      addNumber(args, "--overexp-threshold", workerNumberValue(payload, "overexp_threshold"));
      addBoolean(args, "--dup-removal", workerBooleanValue(payload, "dup_removal"));
      addNumber(args, "--dup-threshold", workerNumberValue(payload, "dup_threshold"));
      return runner(repoRoot, "photo-ai-select-runner.ts", args);
    case "PHOTO_RETOUCH": {
      addString(args, "--project-relative-path", workerStringValue(payload, "project_relative_path", true));
      const files = workerStringArrayValue(payload, "file_names");
      if (!files?.length) throw new Error("PHOTO_RETOUCH에는 file_names가 필요합니다.");
      addString(args, "--file-names-json", JSON.stringify(files));
      addString(args, "--check-type", workerStringValue(payload, "check_type"));
      return runner(repoRoot, "photo-retouch-runner.ts", args);
    }
    case "PHOTO_COLOR_MATCH": {
      addString(args, "--scope", "photo");
      addString(args, "--source-relative-path", workerStringValue(payload, "source_path", true));
      addString(args, "--output-relative-path", workerStringValue(payload, "output_path"));
      const options = isRecord(payload.options) ? payload.options : {};
      const reference = isRecord(payload.reference) ? payload.reference : {};
      addBoolean(args, "--brightness", workerBooleanValue(options, "brightness"));
      addBoolean(args, "--skin-tone", workerBooleanValue(options, "skin_tone"));
      addString(args, "--target-mode", workerStringValue(reference, "mode") || "median");
      addString(args, "--reference-file", workerStringValue(reference, "file"));
      const files = workerStringArrayValue(payload, "selected_file_names");
      if (payload.exact_selection === true) {
        if (!files?.length) throw new Error("색 맞춤에 사용할 NAS JPG가 필요합니다.");
        args.push("--exact-selection-stdin");
        return { ...runner(repoRoot, "person-select-color-match.ts", args), stdin: JSON.stringify(files) };
      }
      if (files) addString(args, "--selected-file-names-json", JSON.stringify(files));
      return runner(repoRoot, "person-select-color-match.ts", args);
    }
    case "PHOTO_COLOR_RENDER":
      addString(args, "--scope", "photo");
      addString(args, "--output-relative-path", workerStringValue(payload, "output_path", true));
      if (Array.isArray(payload.changes)) addString(args, "--changes-json", JSON.stringify(payload.changes));
      if (isRecord(payload.common_recipe)) addString(args, "--common-recipe-json", JSON.stringify(payload.common_recipe));
      if (isRecord(payload.target_measurement)) addString(args, "--target-measurement-json", JSON.stringify(payload.target_measurement));
      return runner(repoRoot, "person-select-color-render.ts", args);
    case "PERSON_SELECT_IMPORT":
      addString(args, "--event-id", workerStringValue(payload, "event_id", true));
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      if (payload.layout === "person-folders" || payload.layout === "project") {
        addString(args, "--layout", payload.layout);
      } else {
        if (!Array.isArray(payload.mappings) || payload.mappings.length === 0) {
          throw new Error("PERSON_SELECT_IMPORT에는 mappings가 필요합니다.");
        }
        addString(args, "--mappings-json", JSON.stringify(payload.mappings));
      }
      return runner(repoRoot, "person-select-import.ts", args);
    case "PERSON_SELECT_DELIVERY_IMPORT":
    case "PERSON_SELECT_GALLERY_IMPORT":
      addString(args, "--event-id", workerStringValue(payload, "event_id", true));
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      if (job.action === "PERSON_SELECT_GALLERY_IMPORT") {
        addString(args, "--delivery-kind", workerStringValue(payload, "delivery_kind", true));
        addString(args, "--source-file", workerStringValue(payload, "source_file"));
        addString(args, "--person-id", workerStringValue(payload, "person_id"));
      }
      return runner(repoRoot, "person-select-delivery-import.ts", args);
    case "PERSON_SELECT_DELIVERY_DOWNLOAD":
    case "PERSON_SELECT_GALLERY_DOWNLOAD":
      addString(args, "--event-id", workerStringValue(payload, "event_id", true));
      addString(args, "--person-id", workerStringValue(payload, "person_id"));
      addString(args, "--fingerprint", workerStringValue(payload, "fingerprint", true));
      if (job.action === "PERSON_SELECT_GALLERY_DOWNLOAD") {
        addString(args, "--gallery-scope", workerStringValue(payload, "gallery_scope", true));
        addString(args, "--delivery-id", workerStringValue(payload, "delivery_id"));
      }
      return runner(repoRoot, "person-select-delivery-download.ts", args);
    case "PERSON_SELECT_COLOR_MATCH":
      addString(args, "--event-id", workerStringValue(payload, "event_id", true));
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      addBoolean(args, "--brightness", workerBooleanValue(payload, "brightness"));
      addBoolean(args, "--skin-tone", workerBooleanValue(payload, "skin_tone"));
      addString(args, "--target-mode", workerStringValue(payload, "target_mode") || "median");
      addString(args, "--reference-file", workerStringValue(payload, "reference_file"));
      return runner(repoRoot, "person-select-color-match.ts", args);
    case "PERSON_SELECT_COLOR_RENDER":
      addString(args, "--event-id", workerStringValue(payload, "event_id", true));
      addString(args, "--output-relative-path", workerStringValue(payload, "output_relative_path", true));
      if (Array.isArray(payload.changes)) addString(args, "--changes-json", JSON.stringify(payload.changes));
      if (isRecord(payload.common_recipe)) addString(args, "--common-recipe-json", JSON.stringify(payload.common_recipe));
      if (isRecord(payload.target_measurement)) addString(args, "--target-measurement-json", JSON.stringify(payload.target_measurement));
      return runner(repoRoot, "person-select-color-render.ts", args);
    case "PERSON_SELECT_DELIVERY_PURGE":
      return runner(repoRoot, "person-select-delivery-purge.ts", args);
    case "PERSON_SELECT_RAW_MATCH":
      addString(args, "--event-id", workerStringValue(payload, "event_id", true));
      addString(args, "--mode", workerStringValue(payload, "mode") || "copy");
      addString(args, "--source", workerStringValue(payload, "source") || "submitted");
      if (payload.clear_mark === true) args.push("--clear-mark");
      if (isRecord(payload.labelNames)) addString(args, "--label-names-json", JSON.stringify(payload.labelNames));
      if (Array.isArray(payload.reviewerIds) && payload.reviewerIds.length) {
        addString(args, "--reviewer-ids-json", JSON.stringify(payload.reviewerIds));
      }
      return runner(repoRoot, "person-select-raw-match.ts", args);
    case "PERSON_SELECT_QUALITY":
      addString(args, "--job-id", workerStringValue(payload, "quality_job_id", true));
      return runner(repoRoot, "person-select-quality.ts", args);
    case "PERSON_SELECT_DOWNLOAD":
      addString(args, "--job-id", workerStringValue(payload, "download_job_id", true));
      return runner(repoRoot, "person-select-download.ts", args);
    case "VIDEO_INTERVIEW_ANALYZE":
      addString(args, "--action", "analyze");
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      addString(args, "--context", workerStringValue(payload, "context"));
      return videoRunner(repoRoot, args);
    case "VIDEO_AUDIO_EXTRACT":
      addString(args, "--action", "extract-audio");
      addString(args, "--source-relative-path", workerStringValue(payload, "source_relative_path", true));
      return videoRunner(repoRoot, args);
    case "PING":
    case NAS_RECONNECT_ACTION:
    case SELF_CHECK_ACTION:
    case "COPY_TEST":
    case BRIDGE_FILE_ACTION:
    case "LIST_FOLDER":
    case "PERSON_SELECT_LIST_FOLDER":
    case "PHOTO_CHECK_WORK_FOLDER":
    case "PHOTO_RAW_MATCH_COPY":
    case "PHOTO_BRIDGE_RAW_MATCH":
    case "PHOTO_BRIDGE_RAW_COPY":
    case "PHOTO_RAW_CLEAN_DOWNLOAD_MARKS":
    case "PHOTO_BRIDGE_RAW_CHECKED":
    case "PHOTO_FIRST_ROUND_JPG":
      return null;
    default:
      throw new Error(`지원하지 않는 Worker action입니다: ${job.action}`);
  }
}
