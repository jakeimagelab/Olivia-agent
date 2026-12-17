import { describe, expect, it } from "vitest";
import { matchesPersonLoginName, planPersonLoginNameUpdates } from "@/lib/person-select/loginNames";

describe("person select login name cleanup", () => {
  it("accepts a manager's name and can replace a legacy login that includes the title", () => {
    const person = { id: "a", display_name: "김가람매니저님", login_name: "김가람매니저님" };
    expect(matchesPersonLoginName(person, "김가람")).toBe(true);
    expect(matchesPersonLoginName({ display_name: "김가람 매니저", login_name: "김가람 매니저" }, "김가람")).toBe(true);
    expect(planPersonLoginNameUpdates([person]).updates).toEqual([
      { id: "a", displayName: "김가람매니저님", currentLoginName: "김가람매니저님", nextLoginName: "김가람" },
    ]);
    expect(matchesPersonLoginName({ ...person, login_name: "김가람" }, "김가람매니저님")).toBe(false);
  });

  it("changes generated role-bearing names without touching custom login names", () => {
    const plan = planPersonLoginNameUpdates([
      { id: "a", display_name: "김정현과장님", login_name: "김정현과장님" },
      { id: "b", display_name: "김하영부장님", login_name: "하영" },
      { id: "c", display_name: "유지나대표님", login_name: "유지나" },
    ]);
    expect(plan.updates).toEqual([{ id: "a", displayName: "김정현과장님", currentLoginName: "김정현과장님", nextLoginName: "김정현" }]);
    expect(plan.skippedCustom).toEqual([{ id: "b", displayName: "김하영부장님", currentLoginName: "하영", nextLoginName: "김하영" }]);
    expect(plan.conflicts).toEqual([]);
  });

  it("blocks the whole cleanup when role removal creates a duplicate login name", () => {
    const plan = planPersonLoginNameUpdates([
      { id: "a", display_name: "김정현과장님", login_name: "김정현과장님" },
      { id: "b", display_name: "김정현부장님", login_name: "김정현부장님" },
    ]);
    expect(plan.updates).toHaveLength(2);
    expect(plan.conflicts).toEqual([{ loginName: "김정현", people: [{ id: "a", displayName: "김정현과장님" }, { id: "b", displayName: "김정현부장님" }] }]);
  });
});
