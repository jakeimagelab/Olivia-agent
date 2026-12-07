import { z } from "zod";
import { CONTI_DEPARTMENT_LIST, getSurgeryTypesForDepartment } from "@/lib/conti/departmentTaxonomy";
import { readShootDate } from "@/lib/conti/shootDays";

const label = (max = 160) => z.string().trim().max(max);
const items = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max);
export const contiSourceSchema = z.object({
  hospitalName: label(),
  specialty: label(),
  doctors: items(z.object({ name: label(90), field: label(300) }), 30),
  equipment: items(z.object({ name: label(), purpose: label(260) }), 60),
  spaces: items(z.object({ floor: label(60), name: label() }), 60),
  treatments: items(z.object({ category: label(), menu: label().optional() }), 30),
  slogans: items(label(400), 12),
  url: label(500).optional(),
});
export type ContiHomepageSource = z.infer<typeof contiSourceSchema>;

export const contiIntakeSchema = z.object({
  sourceInfo: contiSourceSchema.nullable().optional(),
  selectedTreatments: items(label(), 30).default([]),
  shootDays: items(z.object({ label: label(), place: label() }), 30).default([]),
  staff: items(label(90), 30).default([]),
  profileOutfits: items(label(90), 8).default([]),
}).transform((input) => ({
  ...input,
  staff: [...new Set(input.staff.filter(Boolean))],
  profileOutfits: [...new Set(input.profileOutfits.filter(Boolean))],
  shootDays: input.shootDays.flatMap(({ label: value, place }) => value || place ? [{ label: value || "미정", date: readShootDate(value), place }] : []),
}));
export type ContiIntake = z.output<typeof contiIntakeSchema>;

export const CONTI_PROFILE_OUTFITS = ["셔츠 + 넥타이 + 가운", "블라우스 + 가운", "스크럽 + 가운", "개인복장(블랙톤)"];

export const EYE_CATEGORIES = [
  { label: "시력교정", pattern: /시력교정|라식|라섹|스마일|ICL/i, room: "수술실", equipment: /라식|라섹|스마일|굴절|엑시머|비쥬|VisuMax|AMARIS/i },
  { label: "노안·백내장", pattern: /노안|백내장/, room: "수술실", equipment: /백내장|인공수정체|Centurion|Callisto/i },
  { label: "망막·녹내장", pattern: /망막|녹내장|황반|시신경/, room: "검사실", equipment: /망막|녹내장|안저|안압|시야|Daytona|OCT/i },
  { label: "근시클리닉", pattern: /근시|드림렌즈|마이사이트/, room: "검사실", equipment: /시력검사|소아|렌즈|각막지형|굴절/i },
  { label: "안구건조증", pattern: /건조증|IPL|마이봄/, room: "시술실", equipment: /건조|눈물|IPL|마이봄|아쿠아셀|Aqua\s*Cel/i },
];

export function contiDepartmentFor(value: string): string {
  const text = value.toLowerCase().replace(/\s+/g, "");
  return CONTI_DEPARTMENT_LIST.find(({ id, label: name }) => text === id || text.includes(name.replace(/\s+/g, "")))?.id ?? "";
}

export function contiStaffOptions(specialty: string) {
  const common = ["상담실장", "간호사", "수술실 직원", "인포 직원"];
  if (specialty === "ophthalmology") return [common[0], "검안사", ...common.slice(1)];
  if (/dental/.test(specialty)) return [...common, "치과위생사"];
  if (/orthop|rehab|pain|korean/.test(specialty)) return [...common, "치료사"];
  if (/internal|family/.test(specialty)) return [...common, "영양사"];
  return common;
}

export function inferContiDoctorSurgeries(specialty: string, field: string): string[] {
  const aliases: Record<string, RegExp> = { lasik: EYE_CATEGORIES[0].pattern, cataract: EYE_CATEGORIES[1].pattern, retina: EYE_CATEGORIES[2].pattern };
  return getSurgeryTypesForDepartment(specialty).filter(({ id, label: name }) =>
    aliases[id]?.test(field) || name.split(/[·/()]/).some((part) => part.trim() && field.includes(part.trim())),
  ).map(({ id }) => id);
}
