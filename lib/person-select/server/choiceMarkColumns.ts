/** 별점·컬러 열을 추가하기 전 DB에서도 선택 목록은 계속 읽을 수 있게 한다. */
export function choiceMarkColumnsMissing(error: unknown) {
  const { message = "", code = "" } = (error ?? {}) as { message?: string; code?: string };
  return /customer_rating|customer_color_label/u.test(message)
    && /42703|PGRST204|does not exist|schema cache/iu.test(`${code} ${message}`);
}

export async function withChoiceMarkColumns<T>(read: (columns: string) => Promise<T>): Promise<T> {
  try {
    return await read(",customer_rating,customer_color_label");
  } catch (error) {
    if (!choiceMarkColumnsMissing(error)) throw error;
    return read("");
  }
}
