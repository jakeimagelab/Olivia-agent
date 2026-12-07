export type ContiShootDayInput = { label: string; date: string | null; place: string };
export type ContiShootDay = ContiShootDayInput & { id: string; run_id: string; sort: number };

export function readShootDate(value: string): string | null {
  const match = value.match(/^\s*(\d{4})[.\/-]\s*(\d{1,2})[.\/-]\s*(\d{1,2})(?!\d)/);
  if (!match) return null;
  const iso = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export function formatShootDay(day: ContiShootDayInput): string {
  const label = day.label.trim() || day.date || "미정";
  const place = day.place.trim();
  return place && !label.endsWith(place) ? `${label} · ${place}` : label;
}

export function parseExcelShootDay(text: string): ContiShootDayInput {
  const label = text.trim();
  const place = label.replace(/^\d{4}[.\/-]\s*\d{1,2}[.\/-]\s*\d{1,2}[.\s·-]*/, "");
  return { label, date: readShootDate(label), place: place === label ? "" : place };
}

export function defaultContiShootDay<T extends ContiShootDayInput>(days: T[], scene: { name: string; group?: string }): T | undefined {
  const isStudio = (day: T) => /스튜디오|studio/i.test(`${day.label} ${day.place}`);
  const studio = days.find(isStudio);
  const hospital = days.find((day) => !isStudio(day) && /병원|의원|hospital|clinic/i.test(`${day.label} ${day.place}`))
    ?? days.find((day) => !isStudio(day)) ?? days[0];
  return /프로필|메이크업|헤어\s*준비/i.test(`${scene.name} ${scene.group ?? ""}`) ? studio ?? hospital : hospital;
}
