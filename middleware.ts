import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { getSupabaseAdmin } from "@/lib/supabase";

// 팀 채팅 데이터 API(방/멤버 조회 등)는 RLS가 auth.uid() 기준으로 동작해서 pc_admin_session만으로는
// 애초에 유효한 조회가 안 된다 — 실제 Supabase Auth 세션(sb-* 쿠키)이 있는지 직접 확인한다.
// 초대 발급/Drive 연결처럼 관리자 전용인 라우트는 각 핸들러 안에서 pc_admin_session을 따로 체크한다
// (여기서 prefix로 뭉뚱그리면 /api/team-chat/invites/[token]/accept 같은 공개 라우트까지 막혀버린다).
async function hasValidTeamChatMemberSession(req: NextRequest): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return false;
  try {
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll() { return req.cookies.getAll(); },
        setAll() { /* 미들웨어에서는 읽기만 — 토큰 갱신은 팀챗 API 라우트에서 처리 */ },
      },
    });
    const { data: { user } } = await supabase.auth.getUser();
    return Boolean(user);
  } catch {
    return false;
  }
}

const protectedApiPrefixes = [
  "/api/admin",
  "/api/dashboard",
  "/api/desktop-settings",
  "/api/trash",
  "/api/olivia",
  "/api/send-delivery",
  "/api/send-contract",
  "/api/image-generator",
  "/api/variation",
  "/api/conti",
  "/api/conti-chat",
  "/api/conti-drawing",
  "/api/conti-images",
  "/api/website-design",
  "/api/report",
  "/api/ocr-pdf",
  "/api/select-match",
  "/api/blog",
  "/api/workflow",
  "/api/agent",
  "/api/clients",
  "/api/projects",
  "/api/quotes",
  "/api/contracts",
  "/api/transaction-statements",
  "/api/memo",
  "/api/calendar",
  "/api/mailing",
  "/api/contacts",
  "/api/select-galleries",
  "/api/person-select",
  "/api/send-brand-mail",
  "/api/video-conti",
  "/api/brand-analysis",
  "/api/channel-analysis",
  "/api/daily-ideas",
  "/api/library",
  "/api/marketing",
  "/api/hospital-brand-diagnosis",
  "/api/naver-place",
  "/api/medical-ad-check",
  "/api/reviews",
  "/api/submit",
  "/api/seo-delivery",
  "/api/photo-scene-analyze",
  "/api/studio-face-analysis",
  "/api/studio-analysis",
  "/api/portrait-check",
  "/api/video-classify",
  "/api/scene-naming",
  "/api/color-sync",
  "/api/color-check",
  "/api/share-links",
  "/api/prompter-scripts",
  "/api/prompter-projects",
  "/api/prompter-proofread",
  "/api/broll-prompt-generate",
  "/api/youtube-editing", // /api/youtube-editing/* 와 /api/youtube-editing-analyze 를 모두 포함한다
  "/api/work-journal",
  "/api/conti-library",
  "/api/voice",
  "/api/photo-storage",
  "/api/video-studio",
  "/api/ai-trust",
  "/api/billing-consents",
];

// 외부 공유 링크가 허용하는 기능 페이지 → 그 기능에 실제로 필요한 API prefix만 나열.
// /api/clients, /api/select-galleries처럼 고객 데이터·고객 전달과 관련된 API는
// 어떤 기능에도 포함하지 않는다 (고객 관리는 공유 대상에서 완전히 제외).
// /api/auth 같은 로그인 상태 확인용 인프라 API는 특정 기능 전용이 아니라 전역적으로
// 항상 열려 있어야 하므로 protectedApiPrefixes에 아예 넣지 않는다.
const FEATURE_API_SCOPE: Record<string, string[]> = {
  "/memo": ["/api/memo", "/api/calendar"],
  "/calendar": ["/api/calendar", "/api/memo"],
  "/quote": ["/api/quotes", "/api/ocr-pdf"],
  "/conti": ["/api/conti", "/api/conti-chat", "/api/conti-drawing", "/api/conti-images"],
  "/mailing": ["/api/mailing", "/api/contacts", "/api/select-galleries", "/api/send-delivery", "/api/send-brand-mail"],
  "/report": ["/api/report"],
  "/video-conti": ["/api/video-conti", "/api/brand-analysis"],
  "/daily-ideas": ["/api/daily-ideas"],
  "/sns-manager": ["/api/blog", "/api/naver-place", "/api/medical-ad-check"],
  "/review-studio": ["/api/reviews"],
  "/brand-analysis": ["/api/brand-analysis"],
  "/channel-analyzer": ["/api/channel-analysis"],
  "/diagnosis": ["/api/submit"],
  "/image-generator": ["/api/image-generator"],
  "/website-builder": ["/api/website-design"],
  "/seo-delivery": ["/api/seo-delivery", "/api/workflow"],
  "/photo-sorting": ["/api/photo-scene-analyze", "/api/studio-face-analysis", "/api/studio-analysis", "/api/portrait-check"],
  "/video-sorting": ["/api/video-classify"],
  "/raw-select": ["/api/scene-naming"],
  "/select-match": ["/api/select-match"],
  "/photo-retouching": ["/api/color-sync", "/api/color-check"],
  "/prompter": ["/api/prompter-scripts", "/api/prompter-projects", "/api/prompter-proofread"],
};

// 위 기능 페이지들 + 공유 대상에서 제외된 페이지(고객 관리 등) — 공유 세션일 때
// 이 목록에 있는 경로로 이동하면 자신에게 허용된 feature_path 외에는 리다이렉트된다.
const SHARE_SCOPED_PAGE_PATHS = [
  "/",
  ...Object.keys(FEATURE_API_SCOPE),
  "/clients",
  "/portal-admin",
  "/link-generator",
  "/work-journal",
];

// 토큰 → feature_path 조회 결과를 짧게 캐싱해 페이지 이동/연속 API 호출마다
// Supabase를 반복 호출하지 않도록 한다 (예: 영상분류에서 영상 84개를 순서대로 분석할 때).
const shareScopeCache = new Map<string, { featurePath: string | null; cachedAt: number }>();
const SHARE_SCOPE_CACHE_TTL_MS = 30_000;

async function resolveShareScope(token: string): Promise<string | null> {
  const cached = shareScopeCache.get(token);
  if (cached && Date.now() - cached.cachedAt < SHARE_SCOPE_CACHE_TTL_MS) {
    return cached.featurePath;
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from("share_links")
      .select("feature_path, expires_at, revoked_at")
      .eq("token", token)
      .maybeSingle();

    const expired = !!data?.expires_at && new Date(data.expires_at) < new Date();
    const featurePath = data && !data.revoked_at && !expired ? (data.feature_path as string) : null;
    shareScopeCache.set(token, { featurePath, cachedAt: Date.now() });
    return featurePath;
  } catch {
    return null;
  }
}

// 로컬 개발(`next dev`)에서는 매번 로그인 화면을 거치지 않도록 관리자 세션을 우회한다.
// Vercel/프로덕션 빌드는 NODE_ENV가 항상 "production"이라 이 분기를 절대 타지 않는다.
const IS_LOCAL_DEV = process.env.NODE_ENV !== "production";

const LEGACY_WORKSPACE_REDIRECTS: Readonly<Record<string, string>> = {
  "/youtube-editing-conti": "/video-studio?tab=plan&tool=youtube-conti",
  "/broll-prompt": "/video-studio?tab=plan&tool=broll",
  "/prompter": "/video-studio?tab=shoot&tool=prompter",
  "/video-sorting": "/video-studio?tab=post&tool=sorting",
  "/video-production": "/video-studio?tab=publish&tool=ai-video",
};

export async function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const isAdminSession = IS_LOCAL_DEV || req.cookies.get("pc_admin_session")?.value === "active";
  const shareToken = req.cookies.get("pc_share_token")?.value;

  // 내부 관리자는 옛 단독 앱 주소에서도 통합 작업실의 정확한 탭으로 이동한다. 외부 공유
  // 세션은 기존 feature_path 화면을 그대로 써야 하므로 share token이 있을 때는 리다이렉트하지
  // 않는다. /conti/view/[token], /prompter/remote/[code] 같은 하위 공개 경로도 exact match가
  // 아니어서 영향을 받지 않는다.
  const workspaceTarget = LEGACY_WORKSPACE_REDIRECTS[pathname];
  if (isAdminSession && !shareToken && workspaceTarget) {
    const target = new URL(workspaceTarget, req.url);
    req.nextUrl.searchParams.forEach((value, key) => {
      if (!target.searchParams.has(key)) target.searchParams.set(key, value);
    });
    return NextResponse.redirect(target);
  }

  // OLIVIA OS Phase 1.1 — 예전엔 여기서 인증된 세션을 /admin/dashboard/home(기존 Dashboard)으로
  // 즉시 돌려보냈다. 이제 "/" 자체가 로그인 후 기본 화면(Olivia OS Desktop)이라 더 이상 리다이렉트하지
  // 않는다 — app/page.tsx가 인증 여부에 따라 LoginScreen 또는 OliviaDesktop을 그 자리에서 렌더한다.
  // 기존 Dashboard(OliviaAdaptiveStage)는 /admin/dashboard/home에 그대로 남아있다(삭제 안 함).

  // ── 팀 채팅 데이터 API — pc_admin_session이 아니라 팀원 개인 Supabase 세션이 있어야 한다 ──
  if (pathname.startsWith("/api/team-chat/rooms") || pathname.startsWith("/api/team-chat/members") || pathname.startsWith("/api/team/")) {
    if (await hasValidTeamChatMemberSession(req)) return NextResponse.next();
    return NextResponse.json({ ok: false, error: "로그인이 필요합니다." }, { status: 401 });
  }

  // Hospital links authenticate inside the exact token route, independently of an OS session.
  if (/^\/api\/conti\/shares\/[^/]+$/.test(pathname) && ["PATCH", "POST", "DELETE"].includes(req.method)) return NextResponse.next();

  // ── API 보호 ──
  const shouldProtectApi = protectedApiPrefixes.some((prefix) => pathname.startsWith(prefix));
  if (shouldProtectApi) {
    const internalKey = req.headers.get("x-internal-key");
    if (internalKey && internalKey === process.env.INTERNAL_API_KEY) return NextResponse.next();
    if (isAdminSession) return NextResponse.next();

    if (shareToken) {
      const featurePath = await resolveShareScope(shareToken);
      const allowed = featurePath ? FEATURE_API_SCOPE[featurePath] ?? [] : [];
      if (allowed.some((prefix) => pathname.startsWith(prefix))) return NextResponse.next();
    }

    // internal-key를 들고 왔는데도 401이 나는 경우(길이만 비교, 값 자체는 로그에 남기지 않음) —
    // 서버 쪽 INTERNAL_API_KEY 미설정/공백/불일치 여부를 다음 발생 시 바로 확인하기 위한 임시 진단 로그.
    if (internalKey) {
      const envKey = process.env.INTERNAL_API_KEY;
      console.error(
        `[middleware] internal-key 인증 실패: path=${pathname} envKeySet=${Boolean(envKey)} envKeyLen=${envKey?.length ?? 0} headerKeyLen=${internalKey.length} match=${internalKey === envKey}`
      );
    }

    return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  }

  // 새 관리자 콘솔은 정식 관리자 세션에서만 접근한다.
  if ((pathname === "/admin" || pathname.startsWith("/admin/")) && !isAdminSession) {
    return NextResponse.redirect(new URL("/", req.url));
  }
  if (pathname === "/portrait-consent" && !isAdminSession) {
    return NextResponse.redirect(new URL("/", req.url));
  }
  if ((pathname === "/billing-consents" || pathname.startsWith("/billing-consents/")) && !isAdminSession) {
    return NextResponse.redirect(new URL("/", req.url));
  }
  if ((pathname === "/voice-recorder" || pathname.startsWith("/voice-recorder/")) && !isAdminSession) {
    return NextResponse.redirect(new URL("/", req.url));
  }
  if (pathname.startsWith("/photo-tools/") && !isAdminSession) {
    return NextResponse.redirect(new URL("/", req.url));
  }
  if ((pathname === "/remote-files" || pathname.startsWith("/remote-files/")) && !isAdminSession) {
    return NextResponse.redirect(new URL("/", req.url));
  }

  // 팀 채팅 페이지 — 로그인 화면/초대 수락 화면은 세션 없이도 열려야 한다.
  // 그 외(/team-chat, /team-chat/rooms/...)는 관리자 세션 또는 팀원 개인 세션이 있어야 한다.
  // 관리자는 아직 채팅 멤버로 가입 전이어도 초대 발급/Drive 연결 패널은 볼 수 있게 admin 세션도 허용한다.
  const isTeamChatPublicPage = pathname.startsWith("/team-chat/login") || pathname.startsWith("/team-chat/invite");
  if (pathname.startsWith("/team-chat") && !isTeamChatPublicPage) {
    if (!isAdminSession && !(await hasValidTeamChatMemberSession(req))) {
      return NextResponse.redirect(new URL("/team-chat/login", req.url));
    }
  }
  if (pathname === "/team" || pathname.startsWith("/team/")) {
    if (!isAdminSession && !(await hasValidTeamChatMemberSession(req))) {
      return NextResponse.redirect(new URL("/team-chat/login", req.url));
    }
  }

  // ── 공유 세션의 페이지 이동 제한 (정식 관리자 세션이면 제한 없음) ──
  if (!isAdminSession && shareToken && SHARE_SCOPED_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    const featurePath = await resolveShareScope(shareToken);
    if (!featurePath) {
      return NextResponse.redirect(new URL("/s/invalid", req.url));
    }
    if (pathname !== featurePath && !pathname.startsWith(featurePath + "/")) {
      return NextResponse.redirect(new URL(featurePath, req.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/:path*",
    "/admin", "/admin/:path*",
    "/",
    "/team-chat", "/team-chat/:path*",
    "/team", "/team/:path*",
    "/memo", "/memo/:path*",
    "/calendar", "/calendar/:path*",
    "/quote", "/quote/:path*",
    "/conti", "/conti/:path*",
    "/portrait-consent", "/portrait-consent/:path*",
    "/mailing", "/mailing/:path*",
    "/report", "/report/:path*",
    "/video-conti", "/video-conti/:path*",
    "/daily-ideas", "/daily-ideas/:path*",
    "/library", "/library/:path*",
    "/sns-manager", "/sns-manager/:path*",
    "/review-studio", "/review-studio/:path*",
    "/brand-analysis", "/brand-analysis/:path*",
    "/diagnosis", "/diagnosis/:path*",
    "/channel-analyzer", "/channel-analyzer/:path*",
    "/image-generator", "/image-generator/:path*",
    "/website-builder", "/website-builder/:path*",
    "/seo-delivery", "/seo-delivery/:path*",
    "/photo-tools/:path*",
    "/photo-sorting", "/photo-sorting/:path*",
    "/broll-prompt", "/broll-prompt/:path*",
    "/youtube-editing-conti", "/youtube-editing-conti/:path*",
    "/prompter", "/prompter/:path*",
    "/video-sorting", "/video-sorting/:path*",
    "/video-convert", "/video-convert/:path*",
    "/raw-select", "/raw-select/:path*",
    "/select-match", "/select-match/:path*",
    "/photo-retouching", "/photo-retouching/:path*",
    "/clients", "/clients/:path*",
    "/portal-admin", "/portal-admin/:path*",
    "/link-generator", "/link-generator/:path*",
    "/work-journal", "/work-journal/:path*",
    "/remote-files", "/remote-files/:path*",
    "/conti-library", "/conti-library/:path*",
    "/voice-recorder", "/voice-recorder/:path*",
  ],
};
