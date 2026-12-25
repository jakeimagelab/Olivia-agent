import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("Claude Code 규칙 파일", () => {
  it("기존 지침을 가져오고 대표님이 정한 규칙을 담는다", () => {
    const rules = readFileSync(path.join(root, "CLAUDE.md"), "utf8");
    expect(rules.split("\n")[0]).toBe("@AGENTS.md");
    for (const line of [
      "정해진 로직 외의 판단은 하지 않는다.",
      "요청받은 범위만 개발한다.",
      "화면에 보이는 건 실제 상태와 같아야 한다.",
      "지울 수 없는 알림은 만들지 않는다.",
      "결과가 누른 그 자리에 보여야 한다.",
      "현재 디자인을 해치지 않는다.",
      "화면으로도, 채팅으로도 할 수 있어야 한다.",
      "PC와 모바일은 같은 데이터, 같은 동작을 쓴다(docs/design/mobile-redesign.md).",
      "cd ~/olivia-worker && git pull --ff-only origin main && ./ops/mac-studio/install-worker-bin.sh --restart",
      "변경마다 테스트를 추가하거나 고친다.",
      "대표님 호칭은 \"대표님\"이다.",
    ]) expect(rules).toContain(line);
  });

  it("작업실 화면 스킬을 같은 파일로 가리킨다", () => {
    const link = path.join(root, ".claude/skills/olivia-workspace-ui");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(path.isAbsolute(readlinkSync(link))).toBe(false);
    expect(readFileSync(path.join(link, "SKILL.md"), "utf8")).toBe(readFileSync(path.join(root, ".agents/skills/olivia-workspace-ui/SKILL.md"), "utf8"));
  });
});
