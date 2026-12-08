import { ANTHROPIC_UNAVAILABLE, getAnthropicApiKey } from "@/lib/ai/anthropicPolicy";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const { thumbnail, lightingSensitivity = "medium" } = await req.json();
  if (!thumbnail) return NextResponse.json({ ok: false, error: "thumbnail required" }, { status: 400 });

  const apiKey = getAnthropicApiKey();
  if (!apiKey) return NextResponse.json({ ok: false, error: ANTHROPIC_UNAVAILABLE }, { status: 500 });

  const sensitivityNote = {
    loose:  "조명이 극도로 어두운(거의 검정) 경우만 ETC로 분류하세요.",
    medium: "얼굴과 상체가 명확히 어두운 경우 ETC로 분류하세요.",
    strict: "얼굴 밝기가 조금이라도 부족하면 ETC로 분류하세요.",
  }[lightingSensitivity as string] ?? "";

  const prompt = `이 사진은 스튜디오 의사/병원 관계자 프로필 촬영 이미지입니다. 아래 기준으로만 분류하세요.

1. 조명 상태 (lightingStatus):
   - "normal": 얼굴과 상체가 정상적으로 노출된 경우
   - "etc_dark": 얼굴이 명확히 어둡거나 조명 일부가 불발된 컷
   - "etc_black": 조명이 거의 안 터져 전체가 어두운 컷
   - "etc_test": 테스트컷 또는 활용 가치가 없는 컷
   ${sensitivityNote}
   ★ 배경이 어둡다는 이유만으로 ETC 처리하지 마세요. 얼굴/상체가 정상이면 normal입니다.

2. 흰 가운 착용 여부 (hasGown): true | false
   - 흰색 의사 가운(lab coat)을 겉에 입고 있으면 true
   - 가운을 벗은 상태이거나 미착용이면 false

3. 가운 안 의상 또는 주요 의상 (innerWear) — 아래 값 중 하나만 선택:
   - "셔츠"      — 옷깃(칼라)이 있고 앞면에 단추가 세로로 일렬 배치된 셔츠. 목 부분이 뾰족하게 접힌 옷깃 형태
   - "넥타이셔츠" — 위 셔츠 형태 + 넥타이 착용
   - "스크럽"    — 옷깃이 없는 V넥 또는 라운드넥 통짜 상의(수술복 스타일). 단추가 없거나 목 아래 짧은 단추 몇 개만 있고, 가슴에 사각형 주머니가 있는 경우가 많음. 셔츠보다 핏이 헐렁하고 캐주얼함. 파란색/초록색/네이비/그레이 계열이 흔하지만 흰색·검정도 있을 수 있음 — 색상이 아니라 옷깃 유무와 핏으로 판단
   - "블라우스"  — 여성 블라우스 또는 셔츠
   - "탑"        — 여성 탑 또는 티셔츠
   - "기타"      — 정장, 개인 복장, 또는 판단 불가
   ★ 셔츠와 스크럽 구분 핵심: 옷깃(칼라)이 뾰족하게 접혀 있고 단추가 쭉 이어지면 셔츠, 옷깃 없이 V넥/라운드넥이고 통짜로 입는 형태면 스크럽입니다.

4. 포즈 (poseType):
   - "Standing" 또는 "Sitting" 중 하나만 선택
   - 의자·테이블에 앉아 있으면 Sitting
   - 판단 불가 시 "Unknown"

5. 가족·단체 프로필 여부 (isFamilyProfile): 두 명 이상 함께 촬영된 경우 true

반드시 아래 JSON 형식으로만 응답하세요:
{
  "lightingStatus": "normal",
  "hasGown": true,
  "innerWear": "셔츠",
  "poseType": "Standing",
  "isFamilyProfile": false,
  "confidence": 0.87
}`;

  try {
    const imgData = thumbnail.replace(/^data:image\/jpeg;base64,/, "").replace(/^data:image\/png;base64,/, "");
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 150,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imgData } },
            { type: "text", text: prompt },
          ],
        }],
      }),
    });

    const data = await res.json();
    const text = data.content?.[0]?.text ?? "";
    const match = text.match(/\{[\s\S]*?\}/);
    if (!match) throw new Error("JSON 파싱 실패");
    const result = JSON.parse(match[0]);
    return NextResponse.json({ ok: true, ...result });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e.message ?? "분석 실패" }, { status: 500 });
  }
}
