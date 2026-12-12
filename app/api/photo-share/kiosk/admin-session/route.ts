import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { type NextRequest, NextResponse } from "next/server";
import { setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";

export const runtime = "nodejs";

const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 5;
const attemptsByIp = new Map<string, number[]>();
const headers = { "Cache-Control": "private, no-store" };
let lastPrunedAt = 0;

function reserveAttempt(request: NextRequest) {
  const forwarded = request.headers.get("x-vercel-forwarded-for")
    ?? request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip") ?? "";
  const address = forwarded.split(",", 1)[0].trim();
  const ip = isIP(address) ? address : "unknown";
  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  if (now - lastPrunedAt >= WINDOW_MS) {
    for (const [key, attempts] of attemptsByIp) {
      if (attempts[attempts.length - 1] <= cutoff) attemptsByIp.delete(key);
    }
    lastPrunedAt = now;
  }

  const recent = (attemptsByIp.get(ip) ?? []).filter((time) => time > cutoff);
  if (recent.length >= MAX_ATTEMPTS) return Math.ceil((recent[0] - cutoff) / 1000);
  recent.push(now);
  attemptsByIp.set(ip, recent);
  return 0;
}

function matchesAdminPassword(password: unknown) {
  const expected = process.env.ADMIN_PASSWORD;
  if (typeof password !== "string" || !expected) return false;
  const supplied = Buffer.from(password, "utf8");
  const reference = Buffer.from(expected, "utf8");
  return supplied.length === reference.length && timingSafeEqual(supplied, reference);
}

export async function POST(request: NextRequest) {
  const retryAfter = reserveAttempt(request);
  if (retryAfter) {
    return NextResponse.json({ ok: false, error: "비밀번호 확인 시도가 많습니다. 잠시 후 다시 시도해 주세요." }, {
      status: 429, headers: { ...headers, "Retry-After": String(retryAfter) },
    });
  }

  const body: unknown = await request.json().catch(() => null);
  const password = body && typeof body === "object" && "password" in body ? body.password : undefined;
  if (!matchesAdminPassword(password)) {
    return NextResponse.json({ ok: false, error: "비밀번호를 다시 확인해주세요." }, { status: 401, headers });
  }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ ok: false, error: "키오스크 관리자 세션을 시작하지 못했습니다." }, { status: 503, headers });
  }

  const response = NextResponse.json({ ok: true }, { headers });
  setKioskAdminSession(response, true);
  return response;
}
