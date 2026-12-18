import { isPersonSelectCountComplete, type PersonSelectMeData } from "./personSelectPublicModel";

export function personSelectProgress(me: PersonSelectMeData, activeKey?: string, activeCount?: number) {
  const visible = me.categories.filter((item) => item.image_count > 0
    && (item.key !== "homeroom" || Boolean(me.person.group_label)));
  const count = (item: typeof visible[number]) =>
    item.key === activeKey && activeCount !== undefined ? activeCount : item.choices.length;
  const active = visible.find((item) => item.key === activeKey);
  const required = visible.filter((item) => item.need > 0);
  const missing = visible.find((item) => !isPersonSelectCountComplete(item, count(item)));
  const selected = visible.reduce((total, item) => total + count(item), 0);
  const ready = !missing && selected > 0;
  return {
    visible, required, missing, selected, ready,
    canContinue: !!active && isPersonSelectCountComplete(active, count(active)) && (ready || !!missing),
    // A minimum is not the customer's final decision if extra picks are available.
    autoAdvance: ready && visible.every((item) => item.need > 0 && item.max === item.need),
  };
}

export function personSelectFeedbackPath(slug: string, categoryKey: string) {
  return `/pick/${slug}/c/${encodeURIComponent(categoryKey)}/feedback`;
}
