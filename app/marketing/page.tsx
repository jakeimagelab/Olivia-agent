"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Lightbulb, TrendingUp } from "lucide-react";
import GlobalHeader from "@/components/GlobalHeader";
import SegmentedTabs from "@/components/ui/SegmentedTabs";
import CategorySection from "@/components/admin/CategorySection";
import { TOOLS_CONTENT, type ToolDef } from "@/lib/toolNav";

function ToolCard({ tool }: { tool: ToolDef }) {
  const Icon = tool.icon;
  return (
    <Link href={tool.href} className={`admin-menu-card${tool.orange ? " orange" : ""}`}>
      <div className="admin-menu-icon"><Icon size={26} /></div>
      <div className="admin-menu-copy">
        <span>{tool.meta}</span>
        <h2>{tool.title}</h2>
        <p>{tool.desc}</p>
      </div>
      <div className="admin-menu-action" aria-hidden="true"><ArrowRight size={21} /></div>
    </Link>
  );
}

function TodayIdeaBrief() {
  const [idea, setIdea] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/daily-ideas?limit=1", { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => setIdea(json?.ideas?.[0] ?? null))
      .catch(() => setIdea(null))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="mkt-brief-card">
      <div className="mkt-brief-head"><Lightbulb size={15} /> 최근 아이디어{idea?.date ? ` · ${idea.date}` : ""}</div>
      {loading ? (
        <p className="mkt-brief-empty">불러오는 중…</p>
      ) : !idea ? (
        <p className="mkt-brief-empty">만든 아이디어가 없어요. 아이디어 제안 화면에서 직접 만들 수 있어요.</p>
      ) : (
        <>
          <p className="mkt-brief-title">{idea.marketing_idea?.title ?? "마케팅 아이디어"}</p>
          <p className="mkt-brief-desc">{idea.marketing_idea?.body ?? ""}</p>
        </>
      )}
      <Link href="/daily-ideas" className="mkt-brief-link">전체 보기 →</Link>
    </div>
  );
}

function TrendKeywordBrief() {
  const [keywords, setKeywords] = useState<{ keyword: string; value: number }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/trend/dashboard", { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => setKeywords((json?.topKeywords ?? []).slice(0, 5)))
      .catch(() => setKeywords([]))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="mkt-brief-card">
      <div className="mkt-brief-head"><TrendingUp size={15} /> 최근 트렌드 키워드</div>
      {loading ? (
        <p className="mkt-brief-empty">불러오는 중…</p>
      ) : keywords.length === 0 ? (
        <p className="mkt-brief-empty">수집된 키워드가 아직 없어요.</p>
      ) : (
        <ul className="mkt-brief-keywords">
          {keywords.map((k, i) => (
            <li key={i}>{k.keyword}</li>
          ))}
        </ul>
      )}
      <Link href="/trend-dashboard" className="mkt-brief-link">전체 보기 →</Link>
    </div>
  );
}

export default function MarketingDashboardPage() {
  return (
    <main style={{ minHeight: "100vh", background: "var(--mesh-bg)" }}>
      <GlobalHeader title="마케팅 대시보드" description="채널별 마케팅 전략과 지식 베이스를 관리합니다." />
      <div style={{ padding: "20px 24px 0" }}>
        <SegmentedTabs
          ariaLabel="마케팅 섹션 선택"
          value="home"
          onChange={() => {}}
          items={[
            { value: "home", label: "홈" },
            { value: "strategy", label: "전략", href: "/marketing/strategy" },
          ]}
        />
      </div>
      <div className="oa-page oa-tools-page">
        <div className="mkt-brief-row">
          <TodayIdeaBrief />
          <TrendKeywordBrief />
        </div>

        <CategorySection
          eyebrow="MARKETING TOOLS"
          title="홍보 & 분석 도구"
          description="트렌드 파악부터 콘텐츠 제작, 신뢰도 진단까지 — 흩어져 있던 마케팅 도구를 한 곳에 모았습니다."
        >
          <div className="admin-menu-grid">
            {TOOLS_CONTENT.map((tool) => <ToolCard key={tool.href} tool={tool} />)}
          </div>
        </CategorySection>
      </div>
    </main>
  );
}
