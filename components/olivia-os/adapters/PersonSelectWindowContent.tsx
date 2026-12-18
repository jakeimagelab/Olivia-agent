"use client";

import dynamic from "next/dynamic";
import { Suspense } from "react";
import type { WindowContext } from "@/lib/store/useOliviaDesktopStore";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import { DesktopWindowProvider, DesktopWindowRouteProvider } from "@/lib/desktopWindowContext";
import { useDesktopAppLauncher } from "../useDesktopAppLauncher";

const loading = <div style={{ padding: 24, color: "var(--muted)" }}>{PHOTO_PROJECTS_LABEL}를 준비하는 중…</div>;
const ListPage = dynamic(() => import("@/app/(client-hub)/person-select/page"), { ssr: false, loading: () => loading });
const KioskAdmin = dynamic(() => import("@/components/photo-share/kiosk/KioskAdmin"), { ssr: false, loading: () => loading });
const DetailPage = dynamic(() => import("@/app/(client-hub)/person-select/[id]/page"), { ssr: false, loading: () => loading });

export function PersonSelectWindowContent({ context }: { context?: WindowContext }) {
  const navigate = useDesktopAppLauncher();
  const route = context?.routeHref ? new URL(context.routeHref, "https://olivia.local") : null;
  const kioskProjectId = route?.pathname.match(/^\/person-select\/kiosk\/([^/]+)\/?$/)?.[1];
  const kioskTab = route?.searchParams.get("tab") === "screen" ? "screen" : "requests";
  const detail = Boolean(route && /^\/person-select\/[^/]+\/?$/.test(route.pathname));
  return <DesktopWindowProvider value={true}>
    <DesktopWindowRouteProvider value={{ routeHref: context?.routeHref, clientId: context?.clientId, workflowRunId: context?.workflowRunId, navigate }}>
      <Suspense fallback={loading}>
        {kioskProjectId
          ? <KioskAdmin key={kioskProjectId + kioskTab} projectId={kioskProjectId} initialTab={kioskTab} />
          : detail ? <DetailPage /> : <ListPage />}
      </Suspense>
    </DesktopWindowRouteProvider>
  </DesktopWindowProvider>;
}
