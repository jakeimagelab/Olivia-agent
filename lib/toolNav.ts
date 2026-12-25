import type { ComponentType } from "react";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import {
  NotebookPen, Calendar, ClipboardList, FileVideo, Users, Link2, Mail,
  BarChart2, Share2, Lightbulb, CalendarCheck, Sparkles, ScanSearch, ShieldCheck,
  ImageDown, Activity, TrendingUp, Globe2, Search, Trash2, Images, Trophy, MessageCircle, Mic,
  Fingerprint, Library, ImagePlus, PenTool, LayoutGrid, Megaphone,
  Target, Scissors, Film, Palette, Clock, FileSignature, Clapperboard, UserCheck, Settings,
} from "lucide-react";

/* /admin 콘솔의 3개 카테고리(관리자 대시보드 / 고객관리 CRM / 개별 기능)와 동일한 분류 —
   세부 페이지 전역 사이드바(GlobalFeatureSidebar)도 같은 기준으로 묶어서 보여준다. */
export type NavCategory = "dashboard" | "crm" | "tools";
export const NAV_CATEGORY_LABEL: Record<NavCategory, string> = {
  dashboard: "관리자 대시보드",
  crm:       "고객관리 CRM",
  tools:     "AI Assistant",
};

export type ToolDef = {
  title: string; desc: string; href: string;
  icon: ComponentType<{ size?: number }>; meta: string; orange: boolean;
  category: NavCategory;
  /* Olivia가 자연어 요청을 이 기능과 매칭할 때 쓰는 대체 표현들 — 없으면 title/meta로만 매칭.
     lib/olivia/features/resolver.ts가 소비한다. */
  aliases?: string[];
};

/* 업무 도구 — 대시보드 왼쪽 그리드 & 전역 사이드바 & Olivia 기능 실행이 공유하는 단일 소스 */
export const TOOLS_WORK: ToolDef[] = [
  // 2026-09 요청으로 잠깐 독립 메뉴에서 뺐다가(고객/프로젝트/일정/업무 상세로만) 사용자가 못 찾겠다고
  // 해서 도로 살렸다 — 이제 둘 다 된다: 메뉴에서도 열리고, 각 상세 화면 안에서도 그 컨텍스트로 쓸 수 있다.
  { title: "메모", desc: "일반 텍스트, 펜 템플릿, AI 음성 요약으로 기록을 정리합니다.", href: "/memo", icon: NotebookPen, meta: "Memo", orange: true, category: "dashboard", aliases: ["메모", "메모장", "노트"] },
  { title: "문서함", desc: "견적서·계약서·콘티·보고서 등 저장된 문서를 한곳에서 찾고 엽니다.", href: "/admin/documents", icon: Library, meta: "Document Library", orange: false, category: "dashboard", aliases: ["문서함", "문서", "최근 문서", "저장된 문서", "자료함"] },
  { title: "음성 기록", desc: "미팅을 녹음하고 화자를 구분해 내용을 자동 정리합니다.", href: "/voice-recorder", icon: Mic, meta: "Olivia Recorder", orange: false, category: "dashboard", aliases: ["녹음", "음성녹음", "음성 녹음", "음성 기록", "음성기록", "음성메모", "음성 메모", "미팅 녹음", "회의 녹음", "녹음기", "레코더"] },
  { title: "팀 채팅", desc: "스튜디오 팀원들과 채팅방을 만들어 대화하고 파일을 주고받습니다.", href: "/team-chat", icon: MessageCircle, meta: "Team Chat", orange: false, category: "dashboard", aliases: ["팀채팅", "팀 채팅", "팀 대화"] },
  { title: "설정", desc: "올리비아가 기억하는 업무 규칙과 팀 채팅 파일 저장소를 관리합니다.", href: "/admin/team-chat-settings", icon: Settings, meta: "Settings", orange: false, category: "dashboard", aliases: ["설정", "올리비아 기억", "기억하는 규칙", "업무 규칙"] },
  { title: "업무 캘린더", desc: "날짜별 촬영·미팅·행정 할일을 한 화면에서 관리합니다.", href: "/calendar", icon: Calendar, meta: "Task Calendar", orange: false, category: "dashboard", aliases: ["캘린더", "일정", "달력", "스케줄"] },
  { title: "업무일지", desc: "촬영 일정별 To-do와 장비·렌탈 준비사항을 관리합니다.", href: "/work-journal", icon: ClipboardList, meta: "Shoot Log", orange: false, category: "dashboard", aliases: ["업무일지", "촬영 준비"] },
  { title: "워크스페이스", desc: "팀 채팅·목표·프로젝트·리포트를 한 곳에서 관리합니다.", href: "/team", icon: LayoutGrid, meta: "Workspace", orange: false, category: "dashboard", aliases: ["워크스페이스"] },
  { title: "마케팅 대시보드", desc: "채널별 마케팅 전략과 지식 베이스를 관리합니다.", href: "/marketing", icon: Megaphone, meta: "Marketing", orange: false, category: "tools", aliases: ["마케팅", "마케팅 대시보드"] },
  // 카카오 AI 비서(/admin/kakao-assistant)는 2026-08-14 요청으로 앱 내 네비게이션(사이드바/더보기/
  // 빠른실행/Olivia open_feature)에서만 숨겼다 — 웹훅·백엔드는 그대로 동작하니 실제 카카오 채널
  // 사용에는 영향 없다. 필요해지면 이 줄만 다시 추가하면 된다.
  { title: "견적서 생성", desc: "촬영 패키지와 옵션을 선택해 견적서 PDF를 생성합니다.", href: "/quote", icon: ClipboardList, meta: "Quote Builder", orange: false, category: "tools", aliases: ["견적서", "견적", "견적서 생성", "견적 만들어줘"] },
  // /contract 페이지는 있었지만(app/contract/page.tsx) 이 레지스트리에 등록이 안 돼 있어
  // "계약서 페이지 열어줘"조차 열리지 않았다(2026-08-30, PHASE 3 조사로 확인) — 견적과 동일한
  // 패턴으로 등록한다.
  { title: "계약서 생성", desc: "견적 데이터를 이어받아 계약서 PDF를 생성하고 서명을 받습니다.", href: "/contract", icon: FileSignature, meta: "Contract Builder", orange: false, category: "tools", aliases: ["계약서", "계약서 작성", "계약", "계약서 만들어줘"] },
  { title: "콘티", desc: "진료과와 촬영 항목을 선택해 병원 촬영 콘티를 자동 생성합니다.", href: "/conti", icon: FileVideo, meta: "Storyboard", orange: false, category: "tools", aliases: ["콘티", "촬영 콘티", "콘티 만들기", "촬영계획", "촬영 계획"] },
  { title: "초상권 동의서", desc: "촬영 대상자의 사진·영상 촬영 및 활용 동의서를 작성하고 서명을 받습니다.", href: "/portrait-consent", icon: FileSignature, meta: "Portrait Consent", orange: false, category: "tools", aliases: ["초상권", "초상권 동의서", "촬영 동의서", "사진 동의서", "영상 동의서"] },
  { title: "고객 관리", desc: "병원별 상담→견적→계약→촬영→전달 단계를 관리하고 업무 현황을 추적합니다.", href: "/clients", icon: Users, meta: "Client Management", orange: true, category: "crm", aliases: ["고객관리", "고객 관리", "고객", "고객 목록", "고객리스트", "CRM", "클라이언트"] },
  { title: "셀렉 갤러리", desc: "고객에게 촬영본을 전달하고 셀렉을 받는 갤러리를 관리합니다.", href: "/select-galleries", icon: Images, meta: "Select Gallery", orange: false, category: "crm", aliases: ["셀렉갤러리", "셀렉 갤러리", "갤러리"] },
  { title: PHOTO_PROJECTS_LABEL, desc: "사진 셀렉과 현장 키오스크 프로젝트를 관리합니다.", href: "/person-select", icon: UserCheck, meta: "Photo Projects", orange: false, category: "crm", aliases: ["사진선택", "사진공유", "개인별 사진 셀렉", "선생님 사진 셀렉", "학생 사진 셀렉", "Person Select"] },
  { title: "PER 리워드", desc: "고객 추천 리워드 적립·신청·후속 관리를 처리합니다.", href: "/per", icon: Trophy, meta: "PER Reward", orange: false, category: "crm", aliases: ["PER", "리워드"] },
  { title: "고객 포털 관리", desc: "병원 고객에게 전달할 고객 전용 포털 링크를 생성하고 수정 요청·리뷰를 관리합니다.", href: "/portal-admin", icon: Link2, meta: "Client Portal", orange: false, category: "crm", aliases: ["고객포털", "고객 포털"] },
  { title: "통합 메일링", desc: "견적서·계약서·갤러리 등 메일 초안을 한 곳에서 확인·발송합니다.", href: "/mailing", icon: Mail, meta: "Unified Mailing", orange: false, category: "dashboard", aliases: ["메일링", "메일함"] },
  { title: "Olivia Bridge", desc: "촬영 폴더를 중심으로 JPG·RAW를 탐색하고 사진 도구를 한 화면에서 실행합니다.", href: "/olivia-bridge", icon: Images, meta: "Photo Workspace", orange: false, category: "tools", aliases: ["사진작업실", "사진 작업실", "올리비아 브릿지", "Olivia Bridge", "브릿지", "사진 브릿지", "Bridge", "사진분류", "사진 분류"] },
  { title: "RAW 매칭", desc: "선택한 JPG와 대응하는 RAW 원본을 매칭해 Selected_RAW 폴더에 복사하거나 이동합니다.", href: "/select-match", icon: Target, meta: "RAW Match", orange: false, category: "tools", aliases: ["셀렉매칭", "셀렉 매칭", "RAW매칭", "RAW 매칭", "원본매칭", "원본 매칭", "매칭", "파일명으로 찾기", "파일 순서 검토"] },
  { title: "메타데이터 셀렉", desc: "파일명이 바뀐 선택본을 촬영시간(EXIF)으로 원본 JPG·RAW와 매칭합니다.", href: "/metadata-select", icon: Clock, meta: "Metadata Select", orange: false, category: "tools", aliases: ["메타데이터셀렉", "메타데이터 셀렉", "촬영시간매칭", "촬영시간 매칭", "EXIF매칭", "EXIF 매칭", "파일명 변경 매칭"] },
  { title: "T컷 정리", desc: "눈 감음·흔들림·얼굴 식별 불가 조명 JPG 후보를 확인한 뒤 Trash_JPG로 이동합니다.", href: "/raw-select", icon: Scissors, meta: "T-Cut", orange: false, category: "tools", aliases: ["T컷", "T컷 정리", "컷정리", "컷 정리", "AI T컷", "실패컷"] },
  { title: "영상 분류", desc: "영상 파일을 AI가 카테고리별로 자동 분류하거나 촬영 시간 간격으로 Scene 폴더로 나누어 정리합니다.", href: "/video-sorting", icon: Film, meta: "Video Sorting", orange: false, category: "tools", aliases: ["영상분류", "영상 분류", "비디오 분류", "AI 영상 분류", "시간차 분류", "영상 정렬"] },
  { title: "영상제작", desc: "Higgsfield 영상 모델로 촬영 이미지와 프롬프트를 영상으로 제작합니다.", href: "/video-production", icon: Clapperboard, meta: "Video Production", orange: false, category: "tools", aliases: ["영상제작", "영상 제작", "AI 영상", "이미지 투 비디오", "image to video", "text to video"] },
  { title: "사진 보정", desc: "보정본의 얼굴 밝기·톤을 맞추고, 직접 편집하고, 색감을 분석합니다.", href: "/photo-retouching", icon: Palette, meta: "Photo Retouching", orange: false, category: "tools", aliases: ["사진보정", "색감보정", "리터칭", "포토샵 보정", "색감 체크", "피부톤 분석", "가운 색 보정", "색감 동기화"] },
  { title: "B롤 이미지 프롬프트", desc: "유튜브 대본에서 구간을 골라 이미지 생성 AI에 바로 쓸 영문 프롬프트를 만듭니다.", href: "/broll-prompt", icon: ImagePlus, meta: "B-roll Prompt", orange: false, category: "tools", aliases: ["B롤", "비롤"] },
  { title: "유튜브 편집 콘티", desc: "대본을 장면별로 나누고 손글씨로 카메라, 자막, 자료화면과 편집 효과를 설계합니다.", href: "/youtube-editing-conti", icon: PenTool, meta: "Editing Storyboard", orange: false, category: "tools", aliases: ["유튜브 편집 콘티", "편집 콘티"] },
  { title: "프롬프터", desc: "대본을 입력해 반전·자동스크롤·타이머와 함께 읽으며 동시 녹화합니다.", href: "/prompter", icon: Mic, meta: "Teleprompter", orange: false, category: "tools", aliases: ["프롬프터", "텔레프롬프터", "대본 띄워줘", "대본 화면", "프롬프터 실행", "프롬프터 열어줘"] },
  { title: "업무 리포트", desc: "AI 활동 기록, 병원별 통계, 일별 차트를 한눈에 확인합니다.", href: "/report", icon: BarChart2, meta: "Weekly Report", orange: false, category: "tools", aliases: ["업무 리포트", "리포트", "주간 리포트"] },
  { title: "외부 공유 링크", desc: "비밀번호 없는 외부인에게 특정 기능 하나만 열어주는 링크를 생성·관리합니다.", href: "/link-generator", icon: Share2, meta: "Share Links", orange: false, category: "dashboard", aliases: ["공유 링크", "외부 공유"] },
  { title: "휴지통", desc: "삭제한 상담·일정·고객·콘티를 30일 동안 확인하고 복원합니다.", href: "/trash", icon: Trash2, meta: "Recovery Bin", orange: false, category: "dashboard", aliases: ["휴지통"] },
];

export const TOOLS_CONTENT: ToolDef[] = [
  { title: "아이디어 제안", desc: "오늘 제작할 클라이언트 홍보 콘텐츠 아이디어를 AI가 매일 제안합니다.", href: "/daily-ideas", icon: Lightbulb, meta: "Idea Proposal", orange: true, category: "tools", aliases: ["아이디어 제안", "콘텐츠 아이디어"] },
  { title: "홍보 콘텐츠 제작", desc: "블로그·인스타·네이버 플레이스 홍보 콘텐츠를 클라이언트별로 제작합니다.", href: "/sns-manager", icon: CalendarCheck, meta: "Content Production", orange: false, category: "tools", aliases: ["홍보 콘텐츠", "SNS 관리"] },
  // href는 그대로 /review-studio를 유지한다 — isIntegratedToolHref/getWorkspaceAwareTools가
  // 이 값을 workspaceGroups.ts의 sourceHrefs와 비교해 이 항목을 단독 카드에서 제외하고, 실제
  // 검색·전체보기 노출은 workspaceGroups.ts의 "리뷰 콘텐츠" 그룹 항목(href: /clients/reviews)이
  // 대신한다. 여기를 바꾸면 두 항목이 동시에 노출되는 중복 카드가 생긴다.
  { title: "리뷰컨텐츠", desc: "클라이언트 반응을 수집해 포토클리닉 홍보 인스타 콘텐츠로 만듭니다.", href: "/review-studio", icon: Sparkles, meta: "Review Content", orange: false, category: "tools", aliases: ["리뷰 콘텐츠", "리뷰컨텐츠"] },
  { title: "홈페이지 브랜드 분석", desc: "병원 홈페이지 URL만 입력하면 브랜드 키워드·촬영 방향·브랜드필름 문장·콘티를 자동 분석합니다.", href: "/brand-analysis", icon: ScanSearch, meta: "Brand Analysis", orange: true, category: "tools", aliases: ["브랜드 분석", "홈페이지 브랜드 분석"] },
  { title: "GEO 레이더", desc: "특정 지역에서 AI가 실제로 추천하는 병원과 출처를 반복 측정합니다.", href: "/geo-radar", icon: ShieldCheck, meta: "AI 추천 병원 역분석", orange: true, category: "tools", aliases: ["GEO 레이더", "GEO", "레이더", "AI 추천 병원 역분석", "AI 검색 진단", "역분석", "신뢰 격차"] },
  { title: "병원이미지 진단", desc: "병원 현황에 맞는 사진 콘텐츠 방향을 AI가 진단합니다.", href: "/diagnosis", icon: ImageDown, meta: "Clinic Diagnosis", orange: false, category: "tools", aliases: ["병원이미지 진단", "이미지 진단"] },
  { title: "병원브랜드이미지 진단", desc: "홈페이지·플레이스·블로그·인스타그램에서 환자에게 전달되는 병원의 전체 인상을 진단합니다.", href: "/hospital-brand-image-diagnosis", icon: Fingerprint, meta: "Brand Image Diagnosis", orange: false, category: "tools", aliases: ["병원브랜드이미지 진단", "브랜드 이미지 진단"] },
  { title: "병원 채널 분석", desc: "인스타그램·홈페이지·네이버 플레이스·블로그를 함께 분석합니다.", href: "/channel-analyzer", icon: Activity, meta: "Channel Analysis", orange: false, category: "tools", aliases: ["채널 분석", "병원 채널 분석"] },
  { title: "병원 트렌드 분석", desc: "SNS·키워드 검색량·경쟁사 현황을 업종별로 수집해 AI 인사이트와 함께 보여줍니다.", href: "/trend-dashboard", icon: TrendingUp, meta: "Trend Dashboard", orange: true, category: "tools", aliases: ["트렌드 분석", "트렌드 대시보드"] },
  { title: "리얼 이미지 디렉터", desc: "올리비아가 촬영 디렉팅하고 OpenAI로 실사 병원 이미지를 생성합니다.", href: "/image-generator", icon: Sparkles, meta: "Real Image Director", orange: true, category: "tools", aliases: ["이미지 디렉터", "이미지 생성"] },
  { title: "홈페이지 제작", desc: "병원 홈페이지 제작 요청과 기획 정보를 정리합니다.", href: "/website-builder", icon: Globe2, meta: "Website Builder", orange: false, category: "tools", aliases: ["홈페이지 제작", "웹사이트 제작"] },
  { title: "AI 검색 최적화", desc: "납품 사진의 SEO 파일명·ALT·캡션·메타데이터를 자동 생성합니다.", href: "/seo-delivery", icon: Search, meta: "SEO Delivery", orange: true, category: "tools", aliases: ["SEO", "검색 최적화"] },
  { title: "라이브러리", desc: "명언·비즈니스 영어·마케팅 사례·컨설팅 프레임워크·세계 이슈를 모아둔 개인 지식창고입니다.", href: "/library", icon: Library, meta: "Reference Library", orange: false, category: "tools", aliases: ["라이브러리"] },
];

/* 전역 사이드바용 — 대시보드 항목까지 포함한 순서 있는 전체 목록 */
export const ALL_TOOLS: ToolDef[] = [...TOOLS_WORK, ...TOOLS_CONTENT];

/* 전역 사이드바가 /admin과 같은 3분류로 그룹핑해 보여줄 때 쓰는 헬퍼 */
export function groupToolsByCategory(tools: ToolDef[] = ALL_TOOLS): { category: NavCategory; label: string; items: ToolDef[] }[] {
  const order: NavCategory[] = ["dashboard", "crm", "tools"];
  return order.map((category) => ({
    category,
    label: NAV_CATEGORY_LABEL[category],
    items: tools.filter((t) => t.category === category),
  }));
}
