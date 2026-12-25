import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const HOLE = "\u0000";
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "components", "lib"], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
  .split("\n").filter(Boolean);
const routes = files.filter((file) => /^app\/(?:.*\/)?route\.tsx?$/u.test(file))
  .map((file) => path.dirname(file).split("/").slice(1).filter((part) => !/^\(.*\)$/u.test(part)))
  .filter(([first]) => first === "api");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** 주소 안의 ${값}은 HOLE로 바꿔 두고, 실제 app/api 폴더와 한 칸씩 맞춰 본다. */
export function routeExists(address: string, known = routes) {
  const parts = address.split(/[?#]/u)[0].split("/").filter(Boolean);
  return known.some((route) => {
    for (let index = 0; index < Math.max(route.length, parts.length); index += 1) {
      const folder = route[index];
      const part = parts[index];
      if (folder?.startsWith("[[...")) return true;
      if (folder?.startsWith("[...")) return part !== undefined;
      if (part === undefined) return false;
      // 마지막 칸이 통째로 값이면 그 안에 하위 경로가 들어 있을 수 있다.
      if (part === HOLE && index === parts.length - 1) return route.length >= parts.length;
      if (folder === undefined) return false;
      if (folder.startsWith("[")) continue;
      if (!new RegExp(`^${part.split(HOLE).map(escape).join(".*")}$`, "u").test(folder)) return false;
    }
    return true;
  });
}

function addressesOf(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return addressesOf(node.expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map((span) => HOLE + span.literal.text).join("")];
  if (ts.isConditionalExpression(node)) return [...addressesOf(node.whenTrue), ...addressesOf(node.whenFalse)];
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return addressesOf(node.left).map((left) => left + HOLE);
  return [];
}

const NOT_A_REQUEST = new Set(["startsWith", "includes", "endsWith", "indexOf", "replace", "push", "has", "test", "split"]);

/** fetch("/api/…")와, 같은 모양으로 주소를 첫 값에 받는 공용 요청 함수를 모두 찾는다. */
export function requestedAddresses(source: string, file = "sample.tsx") {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.arguments.length) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText();
      if (!NOT_A_REQUEST.has(name)) found.push(...addressesOf(node.arguments[0]).filter((address) => address.startsWith("/api/")));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

describe("화면이 부르는 서버 주소", () => {
  it("없는 주소를 찾아낸다", () => {
    const known = [["api", "clients", "[id]"], ["api", "files", "[...path]"]];
    expect(requestedAddresses("fetch(`/api/clients/${id}?a=1`); mobileRequest(open ? '/api/x' : '/api/y')")).toEqual([`/api/clients/${HOLE}?a=1`, "/api/x", "/api/y"]);
    expect(routeExists(`/api/clients/${HOLE}?a=1`, known)).toBe(true);
    expect(routeExists("/api/files/a/b", known)).toBe(true);
    expect(routeExists("/api/clients", known)).toBe(false);
    expect(routeExists("/api/image-director", known)).toBe(false);
  });

  it("모든 화면이 실제로 있는 서버 주소만 부른다", () => {
    let checked = 0;
    const missing = files.filter((file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file)).flatMap((file) => {
      let source: string;
      try { source = readFileSync(path.join(root, file), "utf8"); } catch { return []; }
      if (!source.includes("/api/")) return [];
      return requestedAddresses(source, file).flatMap((address) => {
        checked += 1;
        return routeExists(address) ? [] : [`${file} → ${address.replaceAll(HOLE, "${…}")}`];
      });
    });
    expect(checked).toBeGreaterThan(500);
    expect(missing).toEqual([]);
  }, 60_000);
});
