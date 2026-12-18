import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";

const COOKIE = "pc_kiosk_admin";
const MAX_AGE = 60 * 60 * 24 * 30;

function signature(expiry: string) {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const password = process.env.ADMIN_PASSWORD;
  if (!secret || !password) return null;
  return createHmac("sha256", secret)
    .update("photo-share/kiosk-admin\n" + password + "\n" + expiry)
    .digest("base64url");
}

export function setKioskAdminSession(response: NextResponse, active: boolean) {
  const expiry = String(Math.floor(Date.now() / 1000) + MAX_AGE);
  const signed = active ? signature(expiry) : null;
  if (active && !signed) return;
  response.cookies.set(COOKIE, signed ? expiry + "." + signed : "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/photo-share/kiosk",
    maxAge: active ? MAX_AGE : 0,
  });
}

export function isKioskAdmin(request: NextRequest) {
  const value = request.cookies.get(COOKIE)?.value ?? "";
  const match = /^(\d{10,11})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match || Number(match[1]) <= Math.floor(Date.now() / 1000)) return false;
  const signed = signature(match[1]);
  return signed !== null && timingSafeEqual(Buffer.from(signed), Buffer.from(match[2]));
}

// Photo projects share the normal Olivia administrator session.
export function canManageKiosk(request: NextRequest) {
  return isAdminSession(request) || isKioskAdmin(request);
}
