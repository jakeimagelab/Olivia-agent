import type { ContiStudioDocument } from "@/components/conti/v2/types";
import { getDepartmentContiTitle } from "@/lib/conti/departmentTaxonomy";
import { formatShootDay } from "@/lib/conti/shootDays";

export function contiSceneStats(scenes: { minutes: number | null }[]) {
  return scenes.reduce<{ minutes: number; missingMinutes: number }>((totals, scene) => ({
    minutes: totals.minutes + (scene.minutes ?? 0),
    missingMinutes: totals.missingMinutes + Number(scene.minutes == null),
  }), { minutes: 0, missingMinutes: 0 });
}

export function contiDocumentSummary(document: ContiStudioDocument, shared: boolean) {
  const hospitalName = document.run.hospital_name?.trim() || "";
  const title = hospitalName
    ? /촬영 콘티$/.test(hospitalName) ? hospitalName : `${hospitalName} 촬영 콘티`
    : document.studioState.importTitle || getDepartmentContiTitle(document.run.specialty || "촬영");
  const shootDays = (document.shootDays ?? []).map(formatShootDay);
  const hospitalEdits = document.scenes.reduce((total, scene) => total + (scene.hospital_edit?.fields.length ?? 0), 0);
  return {
    title, hospitalName, shootDays, sceneCount: document.scenes.length, ...contiSceneStats(document.scenes),
    shareStatus: hospitalEdits ? `병원 수정 ${hospitalEdits}건` : shared ? "공유 중" : "공유 안 함",
  };
}
