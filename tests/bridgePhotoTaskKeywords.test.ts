import { describe, expect, it } from "vitest";
import { parseBridgePhotoTask } from "@/lib/olivia/capabilities/photoTaskKeywords";

describe("Bridge photo chat keywords", () => {
  it.each([
    ["고른거 로우 뽑아", "raw-match"],
    ["ㄱㅁㅈ 매칭", "raw-match"],
    ["별5짜리 원본 복사해줘", "raw-match"],
    ["빨간 라벨만 raw 가져와", "raw-match"],
    ["로우매칭", "raw-match"],
    ["1201 벨라비타 jpg 정리좀", "jpg-prep"],
    ["어제 폴더 제이피지 분류", "jpg-prep"],
    ["JPG만 빼줘", "jpg-prep"],
    ["ㅓㅔㅎ정리", "jpg-prep"],
    ["4000으로 줄여", "resize"],
    ["긴변 3000 품질 90 리사이즈", "resize"],
    ["용량 좀 줄여줘", "resize"],
    ["이름 서울온안과_001부터 바꿔", "rename"],
    ["파일명 번호 매겨줘", "rename"],
    ["연출만 분류", "classification"],
    ["프로필 정리해", "classification"],
    ["씬 결과 보여줘", "classification-review"],
    ["티컷 정리", "tcut"],
    ["ㅅ쳐ㅅ 정리", "tcut"],
    ["고른거 보정하자", "retouch"],
    ["원장님한테 셀렉 링크 보내", "gallery-send"],
    ["고객이 고른 거 불러와", "customer-import"],
  ])("reads %s as %s", (message, task) => {
    expect(parseBridgePhotoTask(message)).toMatchObject({ kind: "execute", tasks: [{ task }] });
  });

  it.each([
    "로우파일과 JPG 분리해줘",
    "raw랑 jpg 나눠줘",
    "jpg만 따로 빼",
    "사진 파일 정리해",
    "로우 파일과 제이피지 파일을 분리해 주세요",
    "JPG 를 분리 해 줘",
    "원본은 그대로 두고 JPG만 분리해줘",
  ])("uses the current folder for %s", (message) => {
    const request = parseBridgePhotoTask(message);
    expect(request).toMatchObject({ kind: "execute", tasks: [{ task: "jpg-prep" }] });
    expect(request?.tasks).toHaveLength(1);
    expect(request?.tasks[0].folder).toBeUndefined();
  });

  it("keeps the parameters separate from folder names", () => {
    expect(parseBridgePhotoTask("1201 벨라비타 jpg 정리좀")?.tasks[0].folder).toBeUndefined();
    expect(parseBridgePhotoTask("1201 벨라비타 jpg 분리")?.tasks[0].folder).toBeUndefined();
    expect(parseBridgePhotoTask("어제 폴더 제이피지 분류")?.tasks[0].folder).toBeUndefined();
    expect(parseBridgePhotoTask("서울온안과 사진 RAW 매칭해")?.tasks[0].folder).toBeUndefined();
    expect(parseBridgePhotoTask("고른거 로우 뽑아")?.tasks[0]).not.toHaveProperty("folder");
    expect(parseBridgePhotoTask("별5짜리 원본 복사해줘")?.tasks[0]).toMatchObject({ filter: { rating: { value: 5, atLeast: false } } });
    expect(parseBridgePhotoTask("별5짜리 원본 복사해줘")?.tasks[0]).not.toHaveProperty("folder");
    expect(parseBridgePhotoTask("어도비 ★4 이상 빨간 라벨만 raw 가져와")?.tasks[0]).toMatchObject({
      filter: { rating: { value: 4, atLeast: true }, color: "red", source: "adobe" },
    });
    expect(parseBridgePhotoTask("긴변 3000 품질 90 리사이즈")?.tasks[0]).toMatchObject({ options: { longEdge: 3000, quality: 90 } });
    expect(parseBridgePhotoTask("4000으로 줄여")?.tasks[0]).not.toHaveProperty("folder");
    expect(parseBridgePhotoTask("이름 서울온안과_001부터 바꿔")?.tasks[0]).toMatchObject({
      options: { pattern: "서울온안과_{n}", startNumber: 1, digits: 3 },
    });
    expect(parseBridgePhotoTask("이름 서울온안과_001부터 바꿔")?.tasks[0]).not.toHaveProperty("folder");
    expect(parseBridgePhotoTask("원장님한테 셀렉 링크 보내")?.tasks[0]).not.toHaveProperty("folder");
    expect(parseBridgePhotoTask("고객이 고른 거 불러와")?.tasks[0]).not.toHaveProperty("folder");
  });

  it("keeps questions, negative requests and multiple jobs away from immediate execution", () => {
    expect(parseBridgePhotoTask("RAW 매칭 어떻게 해?")?.kind).toBe("question");
    expect(parseBridgePhotoTask("리사이즈 하지마")?.kind).toBe("cancel");
    expect(parseBridgePhotoTask("오늘 날씨 어때")).toBeUndefined();
    expect(parseBridgePhotoTask("계약서 이름 변경해")).toBeUndefined();
    expect(parseBridgePhotoTask("리사이즈하고 이름 바꿔")?.tasks.map(({ task }) => task)).toEqual(["resize", "rename"]);
    expect(parseBridgePhotoTask("jpg 정리하고 사진 분류해")?.tasks.map(({ task }) => task)).toEqual(["jpg-prep", "classification"]);
  });
});
