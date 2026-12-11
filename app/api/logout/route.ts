import { NextResponse } from "next/server";
import { setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set("pc_admin_session", "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0
  });
  setKioskAdminSession(res, false);
  return res;
}
