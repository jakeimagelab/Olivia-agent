# Olivia AI 호출 점검

`@anthropic-ai/sdk`, `api.anthropic.com`, `ANTHROPIC_API_KEY`, `claude-` 모델명과 크레딧 오류 문구를 기준으로 저장소를 확인했다. 직접 호출은 `OLIVIA_ALLOW_ANTHROPIC=1`과 API 키가 모두 설정된 경우에만 가능하다. `lib/ai/anthropicPolicy.ts`에서 이 조건을 적용한다.

## Hermes 사용 경로

| 위치 | 기능과 적용 결과 |
| --- | --- |
| `lib/olivia/v2/stream/streamRoute.ts`, `lib/olivia/v2/stream/hermesTurn.ts`, `lib/hermes/client.ts` | 일반 대화와 작업 의도 보조 해석은 Hermes가 수행한다. 사진 키워드, 확정된 화면 이동, DB 조회 등은 기존 규칙을 먼저 사용한다. 이전 GPT 직접 호출은 채팅 라우팅에서 제거했다. |
| `lib/quote/aiQuoteReader.ts`, `lib/olivia/v2/toolExecutors/quote.ts` | 기존 Hermes `/olivia/quote-reader`를 재사용한다. 규칙이 읽을 수 있는 견적은 직접 검산하고, 복잡한 원문은 Hermes에 판독을 요청한다. 단절 때는 규칙으로 검산하고 연결 안내를 띄운다. |
| `lib/olivia/v2/toolExecutors/contract.ts` | Hermes가 기존 계약 도구로 의도를 전달한다. 기존 계약서 입력과 저장 검증을 사용한다. |
| `app/api/olivia/client-chat/route.ts` | 고객별 채팅은 Hermes가 기존 허용 도구에서 다음 동작을 선택한다. 고객·문서 범위와 도구 실행은 서버가 결정한다. |
| `app/api/olivia/route.ts`, `app/api/olivia/stream/route.ts`, `lib/assistant/core/legacyOliviaCore.ts` | 이전 웹·카카오·텔레그램 응답 형식을 유지하고 텍스트 해석을 Hermes로 전환했다. 기존 이미지/PDF 판독은 Claude 명시 활성화가 필요하다. |
| `lib/teamChat/oliviaReply.ts`, `lib/assistant/actions/email.ts`, `lib/olivia/meetingAssistant.ts` | 팀 채팅 답변, 메일 요약, 미팅 메모 판독은 Hermes의 텍스트 판독 경로를 사용한다. |
| `lib/conti/readHomepage.ts` | 홈페이지 본문, 메뉴, 의료진 사진 대체 텍스트와 붙여넣은 글은 Hermes로 판독한다. 소개 사진에만 들어 있는 글은 기존 이미지 판독 경로가 필요하다. |
| `lib/ai/textMessages.ts`, `lib/ai/claudeMessages.ts` | 채팅 외 텍스트 생성에 Hermes 기본 경로와 명시 활성화용 Claude 경로를 제공한다. 기존 기능의 응답 형식을 유지한다. |

## 채팅 밖에서 기본 Hermes로 전환한 직접 호출 위치

- 브랜드·채널 진단 `app/api/brand-analysis/route.ts`, `app/api/hospital-brand-diagnosis/analyze-channel/route.ts`, `app/api/hospital-brand-diagnosis/compile/route.ts`, `lib/channelAnalysis.ts`
- 콘텐츠·마케팅 `app/api/caption/route.ts`, `app/api/daily-ideas/route.ts`, `app/api/marketing/strategies/[id]/suggestions/route.ts`, `app/api/reviews/generate/route.ts`, `app/api/youtube-content/route.ts`, `lib/trend/insights.ts`
- 영상·이미지 작업의 텍스트 단계 `app/api/broll-prompt-generate/route.ts`, `app/api/image-generator/route.ts`, `app/api/prompter-proofread/route.ts`, `app/api/video-conti/bgm-upload/route.ts`, `app/api/video-conti/generate-scenes/route.ts`
- 예약 텍스트 요약 `app/api/cron/daily-ideas/route.ts`, `app/api/cron/weekly-report/route.ts`

## Claude 직접 호출을 명시 활성화용으로 보존한 위치

| 위치 | 보존 이유 |
| --- | --- |
| `app/api/conti/parse-pdf/route.ts`, `app/api/conti-library/[id]/analyze/route.ts` | PDF 표 배치, 스캔 이미지, 긴 장면 정보가 필요하다. 현재 Hermes 판독 인터페이스는 텍스트만 받는다. |
| `app/api/department-scene/route.ts`, `app/api/hospital-brand-diagnosis/analyze-visual/route.ts`, `app/api/portrait-check/route.ts`, `app/api/review-layout-assets/[assetId]/analyze/route.ts`, `app/api/scene-naming/route.ts`, `app/api/studio-analysis/route.ts`, `app/api/studio-face-analysis/route.ts` | 인물·장면·레이아웃 등 이미지 판독을 사용한다. |
| `lib/photo-classifier/server/sceneAi.ts`, `lib/photo-classifier/node/remotePhotoSortRunner.ts` | 프로필 이미지 판독 경로와 워커의 활성화 판정이다. 다른 분류 모델과 RAW 매칭의 파일 처리 규칙은 기존 구현을 사용한다. |
| `lib/video-interview/node/runVideoInterview.ts` | 전사 결과의 강제 구조화 도구 호출과 출력이 잘렸을 때의 재요청을 사용한다. 현재 Hermes 텍스트 판독 응답 한도는 4,000토큰이다. |
| `app/api/seo-delivery/generate/route.ts`, `app/api/website-design/route.ts`, `app/api/youtube-editing-analyze/route.ts` | 긴 문서·페이지·편집 콘티 생성을 위해 기존 출력 한도를 유지한다. |
| `app/api/cron/library-world-digest/route.ts`, `lib/ai-trust/providers.ts` | Claude 웹 검색 결과와 출처를 사용한다. AI 신뢰도 비교는 모델 제공자 자체도 측정 대상으로 삼는다. |

`lib/olivia/attachmentAnalysis.ts`의 SDK 참조는 타입과 첨부 형식 정의다. `lib/ai/claudeModel.ts`의 모델명, `components/geo-radar/previewData.ts`의 미리보기 자료, 패키지 의존성, 환경변수 예시, 운영 문서와 테스트도 확인했다. `lib/system-status/service.ts`는 Claude가 켜진 경우에만 해당 키를 점검한다.

Hermes의 `/health` 결과를 머리줄 Mac Studio 상태에 사용한다. NAS와 로컬 파일의 접근 상태는 기존 소스를 사용한다. 채팅 밖의 분류 비전, 전사, 임베딩, 이미지 생성과 같은 별도 모델 작업에는 각 기능의 기존 제공자를 유지했다.
