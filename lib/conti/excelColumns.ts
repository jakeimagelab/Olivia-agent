import type { ContiMedia } from "@/components/conti/v2/types";

export const CONTI_EXCEL_CREATOR = "Olivia · PhotoClinic";

export const CONTI_EXCEL_COLUMNS = [
  { key: "scene_code", label: "No", aliases: ["번호", "장면 번호", "씬 번호", "장면 코드"] },
  { key: "group", label: "구분", aliases: ["분류", "그룹", "카테고리"] },
  { key: "name", label: "장면", aliases: ["장면명", "장면 이름", "씬", "Scene", "촬영 장면"] },
  { key: "shoot_day", label: "촬영일", aliases: ["촬영 날짜", "촬영일자", "촬영 일정", "일자"] },
  { key: "fixed_time_text", label: "촬영시간", aliases: ["촬영 시각", "촬영 시간대", "고정 시각", "시간"] },
  { key: "minutes", label: "분", aliases: ["소요시간", "소요시간(분)", "소요 분", "시간(분)"] },
  { key: "media", label: "사진/영상", aliases: ["사진·영상", "촬영 매체", "사진 및 영상", "사진+영상"] },
  { key: "keyword", label: "키워드", aliases: ["핵심 키워드"] },
  { key: "description", label: "설명", aliases: ["장면 설명", "촬영 설명", "촬영 내용", "내용"] },
  { key: "space_text", label: "장소", aliases: ["촬영 장소", "공간"] },
  { key: "people_text", label: "인물", aliases: ["등장 인물", "출연 인물", "출연자", "인원"] },
  { key: "patient_role_text", label: "환자 역할", aliases: ["환자", "환자역"] },
  { key: "preparation_text", label: "준비사항(병원요청)", aliases: ["준비사항", "준비물", "병원 요청", "병원 준비사항"] },
  { key: "note", label: "촬영순서", aliases: ["촬영순서(병원 메모)", "병원 메모", "병원 촬영 메모"] },
] as const;

export type ContiExcelColumnKey = (typeof CONTI_EXCEL_COLUMNS)[number]["key"];

export type ContiExcelScene = Record<Exclude<ContiExcelColumnKey, "minutes" | "media">, string> & {
  minutes: number | null;
  media: ContiMedia;
  extra: Record<string, string>;
  minutesWith?: string;
};

export type ContiExcelChecklistItem = {
  item: string;
  notes?: string;
  completed?: boolean;
  assignee?: string;
  derived?: boolean;
};

export type ContiExcelImport = {
  conti: ContiExcelScene[];
  checklist: ContiExcelChecklistItem[];
  extraColumns: string[];
  hospitalName?: string;
};

export function sharedMinutesLabel(code: string): string {
  return `${code}번과 함께`;
}
