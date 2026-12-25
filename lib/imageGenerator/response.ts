export type ImageGeneratorResult = { ok: true; prompt?: string; images?: string[] };

const REASON_BY_STATUS: Record<number, string> = {
  401: "로그인이 풀렸어요. 다시 로그인한 뒤 눌러 주세요.",
  413: "사진 용량이 너무 커서 보내지 못했어요.",
  504: "이미지를 만드는 데 너무 오래 걸려 멈췄어요. 다시 눌러 주세요.",
};

/** 이미지 생성 응답을 읽는다. 서버가 JSON이 아닌 오류 화면을 보내도 사람이 읽을 이유를 남긴다. */
export async function readImageResponse(response: Response): Promise<ImageGeneratorResult> {
  const body = await response.json().catch(() => null) as { ok?: boolean; error?: string; images?: string[] } | null;
  if (response.ok && body?.ok) {
    if (!body.images?.length) throw new Error("만들어진 이미지가 없어요. 다시 눌러 주세요.");
    return body as ImageGeneratorResult;
  }
  throw new Error(body?.error || REASON_BY_STATUS[response.status] || `이미지를 만들지 못했어요. 다시 눌러 주세요. (오류 ${response.status})`);
}
