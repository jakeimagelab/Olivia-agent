import { generateContiDraft, type DraftScene, type GenerateContiContext, type GenerateContiInput } from "@/lib/conti/generate";
import { EYE_CATEGORIES, type ContiHomepageSource, type ContiIntake } from "@/lib/conti/homepageInput";
import { automaticContiShotType } from "@/lib/conti/shotType";

const roomAliases: Record<string, RegExp> = {
  로비: /로비|안내데스크|대기실/,
  접수: /접수|안내데스크|인포/,
  상담실: /상담/,
  진료실: /진료실|외래/,
  검사실: /검안실|검사실/,
  수술실: /수술실|수술센터/,
  시술실: /시술실|처치실/,
};

function findRoom(room: string, spaces: ContiHomepageSource["spaces"]) {
  const primary = room.split(" · ")[0];
  const candidates = spaces.filter((space) => space.name === primary || roomAliases[primary]?.test(space.name));
  if (primary === "수술실") return candidates.find((space) => /수술센터/.test(space.name) && space.floor) ?? candidates[0];
  return candidates.find((space) => space.name === primary) ?? candidates[0];
}

function staffFor(people: string, checked: string[]) {
  const basic = /의료진|의사|의료인|원장|한의사|환자|보호자|아이|모델|메이크업|헤어/;
  const rolePattern: Record<string, RegExp> = {
    상담실장: /실장|상담/, 검안사: /검안|검사 담당/, 간호사: /간호/,
    "수술실 직원": /수술실|수술 스태프/, "인포 직원": /인포|접수|안내/,
  };
  const segments = people.split(/[,/]/).map((part) => part.trim()).filter(Boolean);
  const base = segments.filter((part) => basic.test(part));
  const selected = checked.filter((role) => segments.some((part) => rolePattern[role]?.test(part) || part.includes(role) || /^(?:병원\s*)?직원(?:\s*\d.*)?$/.test(part)));
  return [...new Set([...base, ...selected])].join(" · ");
}

export function generateContiIntakeDraft(input: GenerateContiInput, context: GenerateContiContext, intake: ContiIntake) {
  const source = intake.sourceInfo;
  const chosen = source?.treatments.filter(({ category }) => intake.selectedTreatments.includes(category)) ?? [];
  const base = generateContiDraft({
    ...input,
    staffFlags: {
      siljang: intake.staff.includes("상담실장") && !Object.hasOwn(input.checked, "manager-consult"),
      jikwon: intake.staff.includes("인포 직원"),
      other: false,
    },
    extraItems: [...input.extraItems, ...chosen.map(({ category }) => `${category} 연출`)],
  }, { ...context, hospitalStaff: [] });
  const homepageScenes = new Map(chosen.map((item) => [`${item.category} 연출`, item]));
  const staff = intake.staff;
  const scenes: DraftScene[] = base.scenes.map((scene) => {
    const templateKey = scene.templateId?.split(":").at(-1) ?? "";
    const isFixed = ["group-photo", "group-harmony", "reception-harmony", "doctor-makeup", "doctor-profile", "harmony"].includes(templateKey);
    const profile = templateKey === "doctor-profile";
    const homepage = !scene.templateId && homepageScenes.get(scene.name);
    const eye = homepage && input.specialty === "ophthalmology" ? EYE_CATEGORIES.find((category) => category.label === homepage.category) : undefined;
    const wantedRoom = eye?.room ?? (homepage ? "진료실" : scene.spaceText);
    const room = source && findRoom(wantedRoom, source.spaces);
    const otherTreatment = homepage && homepage.category.replace(/\s/g, "");
    const equipment = source?.equipment.filter(({ name, purpose }) => {
      const text = `${name} ${purpose}`;
      if (eye) return eye.equipment.test(text);
      return Boolean(otherTreatment && text.replace(/\s/g, "").includes(otherTreatment));
    }).map(({ name }) => name).slice(0, 4) ?? [];
    const outfits = profile ? intake.profileOutfits.join(" / ") : "";
    const evidence = [homepage ? homepage.menu || homepage.category : "", room ? "둘러보기" : "", equipment.length ? "장비소개" : ""].filter(Boolean);
    const origin = isFixed ? "fixed" : homepage ? "homepage" : "specialty";
    const group = isFixed && ["group-photo", "group-harmony", "reception-harmony"].includes(templateKey) ? "단체"
      : profile || templateKey === "doctor-makeup" ? "의료진"
      : homepage ? eye?.room === "수술실" ? "수술 연출" : "진료 연출"
      : templateKey === "doctor-surgery" ? "수술 연출"
      : templateKey === "staff-work" || templateKey === "reception" ? "직원 연출" : scene.group;
    const basePeople = homepage ? `의료진, 환자${eye?.room === "수술실" ? ", 수술실 직원" : eye?.room === "검사실" ? ", 검사 담당자" : ", 간호사"}` : scene.peopleText;
    const roleText = staffFor(basePeople, staff);
    const groupedStaff = ["group-photo", "group-harmony"].includes(templateKey) ? staff : [];
    const peopleText = [...new Set([...roleText.split(" · ").filter(Boolean), ...groupedStaff])].join(" · ");
    return {
      ...scene,
      group,
      minutes: profile ? 15 * Math.max(1, input.doctorCount) : homepage ? 20 : scene.minutes,
      spaceText: room ? [room.floor, room.name].filter(Boolean).join(" ") : wantedRoom,
      peopleText,
      description: [
        homepage ? `${homepage.category}에 맞는 환자 안내, 의료진 설명과 검사 또는 장비 사용 장면을 촬영` : scene.description,
        equipment.length ? `촬영 장비 · ${equipment.join(", ")}` : "",
        outfits ? `프로필 복장 · ${outfits}` : "",
        evidence.length ? `→ ${source?.url ? "홈페이지" : "붙여넣은 자료"}: ${[...new Set(evidence)].join(" · ")}` : "",
      ].filter(Boolean).join("\n"),
      preparationText: [scene.preparationText, outfits ? `프로필 복장 ${outfits}` : ""].filter(Boolean).join("\n"),
      shotType: automaticContiShotType({ name: scene.name, groupName: group }),
      fieldSources: {
        ...scene.fieldSources, origin, name: origin, people_text: peopleText ? origin : "blank",
        ...(room ? { space_text: "homepage" } : {}),
        ...(evidence.length ? { description: "homepage" } : { description: origin }),
        ...(profile ? { profile_minutes_total: "fixed", minutes: "fixed", ...(outfits ? { preparation_text: "fixed" } : {}) } : {}),
      },
    };
  });
  const groups = [...new Set(scenes.map(({ group }) => group))].map((name, sort) => ({ name, sort }));
  return { ...base, groups, scenes };
}
