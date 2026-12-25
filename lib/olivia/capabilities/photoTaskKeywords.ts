import type { BridgePhotoColor, BridgePhotoFilter, BridgePhotoOptions, BridgePhotoRequest, BridgePhotoTask, BridgePhotoTaskKind } from "@/lib/photo-bridge/chatPhotoTask";

export const PHOTO_TASK_KEYWORDS = {
  jpg: ["jpg", "jpeg", "제이피지", "제피지"],
  raw: ["raw", "로우", "러우", "알로우", "원본"],
  organize: ["정리", "분류", "모아", "빼", "분리", "나눠"],
  match: ["매칭", "찾", "뽑", "복사", "옮", "가져", "빼"],
  resize: ["리사이즈", "resize", "사이즈", "줄여", "축소", "용량", "크기줄"],
  rename: ["이름", "파일명", "리네임", "rename", "넘버링", "번호"],
  change: ["바꿔", "변경", "붙여", "매겨"],
  classification: ["분류", "나눠", "씬", "장면", "연출정리", "프로필정리"],
  review: ["결과", "검토", "확인", "보여"],
  tcut: ["t컷", "티컷", "tcut"],
  retouch: ["보정", "리터치", "레타치", "evoto", "이보토"],
  customer: ["고객", "원장", "병원"],
  gallery: ["보내", "공유", "올려", "갤러리", "링크"],
  selection: ["고른", "골라둔", "골라놓은", "선택한", "선택된", "선택해둔", "셀렉한", "셀렉된", "찍어둔"],
  importSelection: ["불러", "가져", "반영"],
  all: ["전체", "전부", "모두", "모든", "싹"],
  recent: ["어제", "오늘", "아까", "지난번", "방금"],
  question: ["뭐야", "어떻게", "왜", "되나", "할수있어", "할수있나", "가능해", "가능한가", "방법"],
  cancel: ["하지마", "하지말", "말고", "취소", "멈춰", "중지"],
  colors: {
    red: ["빨강", "빨간", "레드"],
    yellow: ["노랑", "노란", "옐로"],
    green: ["초록", "녹색", "그린"],
    blue: ["파랑", "파란", "블루"],
    purple: ["보라", "퍼플"],
  },
} as const;

/** 이 말이 하나라도 있을 때만 "사진 작업인지"를 헤르메스에 묻는다. */
export const PHOTO_JUDGE_WORDS = [
  "사진", "이미지", "촬영본", "촬영파일", "원본", "폴더", "브릿지", "브리지", "bridge",
  ...PHOTO_TASK_KEYWORDS.jpg, "raw", "로우", "러우", "매칭", "정리", "분류", "씬", "장면",
  "리사이즈", "resize", "사이즈", "긴변", "픽셀", "줄여", "축소", ...PHOTO_TASK_KEYWORDS.tcut, ...PHOTO_TASK_KEYWORDS.retouch,
  "파일명", "파일이름", "리네임", "rename", "넘버링", "셀렉", "갤러리", "별점", "★", "컬러라벨", "라벨",
  "빨강", "빨간", "노랑", "노란", "초록", "파랑", "파란", "보라",
  ...PHOTO_TASK_KEYWORDS.selection,
] as const;

const words = PHOTO_TASK_KEYWORDS;
const initialKeys = "r R s e E f a q Q t T d w W c z x v g".split(" ");
const vowelKeys = "k o i O j p u P h hk ho hl y n nj np nl b m ml l".split(" ");
const finalKeys = "r R rt s sw sg e f fr fa fq ft fx fv fg a q qt t T d w c z x v g".split(" ");
const compatibilityKeys = [...initialKeys, ...vowelKeys];
const compatibilityJamo = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const keyboardWords = ["raw", "jpg", "jpeg", "tcut", "evoto", "resize", "rename"];

function englishKey(character: string) {
  const index = character.charCodeAt(0) - 0xac00;
  if (index >= 0 && index < 11172) {
    return initialKeys[Math.floor(index / 588)] + vowelKeys[Math.floor(index / 28) % 21] + (finalKeys[index % 28 - 1] ?? "");
  }
  return compatibilityKeys[compatibilityJamo.indexOf(character)] ?? character;
}

export function restorePhotoKeyboardWords(message: string) {
  return message.replace(/[가-힣ㄱ-ㅣ]+/gu, (word) => {
    let output = "";
    for (let index = 0; index < word.length;) {
      let keys = "";
      let end = index;
      while (end < word.length && keys.length < 6) {
        keys += englishKey(word[end++]).toLowerCase();
        if (keyboardWords.includes(keys)) break;
        if (!keyboardWords.some((candidate) => candidate.startsWith(keys))) break;
      }
      if (keyboardWords.includes(keys)) {
        output += keys;
        index = end;
      } else {
        output += word[index++];
      }
    }
    return output;
  });
}

const compact = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}★]+/gu, "");
const matches = (value: string, list: readonly string[]) => list.some((word) => value.includes(word));
const ratingExpression = /(?:별점?|★|스타|점)\s*([1-5])(?!\d)\s*(?:개|점)?(?:\s*이상)?(?:짜리)?|(?<!\d)([1-5])\s*(?:개\s*)?(?:별점|점|별|★|스타)(?:\s*이상)?(?:짜리)?/iu;
const sizeExpression = /(?:긴\s*변\s*(?:기준\s*)?(\d+)(?!\d)(?:\s*(?:px|픽셀))?)|(?<![\d\p{L}])(\d+)(?!\d)\s*(?:px|픽셀|으로|긴\s*변)(?:로)?/iu;
const qualityExpression = /(?:품질|퀄(?:리티)?|\bq)\s*(\d+)\s*%?/iu;
const namedSequenceExpression = /([^\s"'“”「」,:;!?]+?)[_ -](\d{1,8})\s*부터/u;
const patternExpression = /패턴\s*[:=]?\s*(?:["“「]([^"”」]+)["”」]|([^\s]+))/iu;
const prefixExpression = /(?:접두어|접두사)\s*[:=]?\s*(?:["“「]([^"”」]+)["”」]|([^\s]+))/iu;
const startNumberExpression = /(?:시작\s*번호|번호\s*시작)\s*[:=]?\s*(\d+)|(?<!\d)(\d{1,8})\s*부터/u;

// "JPG전체" is also the name of the folder Olivia creates, and "다 골랐어" says the picking is finished.
const jpgFolderName = /(?<=\/)\s*jpg\s*전체|jpg\s*전체(?=\s*(?:폴더|에서|안|\/))/giu;
const everyPhoto = /(?:^|\s)다(?=\s|$)(?!\s*(?:골|고르|고른|선택|셀렉|찍|했|됐|되|끝))/u;

export function mentionsPhotoWork(message: string) {
  const text = restorePhotoKeyboardWords(message.normalize("NFC"));
  return matches(compact(text), PHOTO_JUDGE_WORDS) || ratingExpression.test(text);
}

/** True only when the user actually said to use every photo in the folder. */
export function asksForWholeFolder(input: string, folder?: string) {
  const message = input.normalize("NFC");
  const text = (folder ? message.replaceAll(folder.normalize("NFC"), " ") : message).replace(jpgFolderName, " ");
  const value = compact(text);
  if (matches(value, words.selection) && !value.includes("말고")) return false;
  return matches(value, words.all) || everyPhoto.test(text);
}

function detectTasks(message: string): BridgePhotoTaskKind[] {
  const value = compact(message);
  const has = (aliases: readonly string[]) => matches(value, aliases);
  const isJpg = has(words.jpg) && has(words.organize)
    || has(["사진파일", "촬영파일"]) && has(["정리", "분리", "나눠"]);
  const isReview = !isJpg && has(["분류", "씬", "장면"]) && has(words.review);
  const isRaw = !isJpg && has(words.raw) && has(words.match);
  const isTcut = has(words.tcut);
  const isImport = has(words.customer) && has(["고른", "선택", "셀렉"]) && has(words.importSelection);
  const isGallery = !isImport && (has(words.customer) || has(["셀렉"])) && has(words.gallery)
    && (!isRaw || has(["갤러리", "공유", "보내", "링크"]));
  return [
    [isJpg, "jpg-prep", [...words.jpg, ...words.organize]],
    [isReview, "classification-review", words.review],
    [!isJpg && !isReview && has(words.classification), "classification", words.classification],
    [isRaw, "raw-match", words.raw],
    [has(words.resize), "resize", words.resize],
    [has(words.rename) && has(words.change), "rename", words.change],
    [isTcut, "tcut", words.tcut],
    [has(words.retouch), "retouch", words.retouch],
    [isGallery, "gallery-send", words.gallery],
    [isImport, "customer-import", words.importSelection],
  ].flatMap(([found, task, aliases]) => found ? [{
    task: task as BridgePhotoTaskKind,
    index: Math.min(...(aliases as readonly string[]).map((word) => value.indexOf(word)).filter((index) => index >= 0)),
  }] : []).sort((a, b) => a.index - b.index).map(({ task }) => task);
}

export function parseOpenJpgCommand(input: string): BridgePhotoRequest | undefined {
  const command = compact(input.normalize("NFC"));
  if (!["미리보기", "jpg정리실행"].includes(command) || /[?？]\s*$/u.test(input)) return;
  return { kind: "execute", tasks: [{
    task: "jpg-prep", filter: { mode: "auto" }, options: {},
    ...(command === "jpg정리실행" ? { jpgPrepCommand: "run" as const } : {}),
  }] };
}

export function parseBridgePhotoTask(input: string): BridgePhotoRequest | undefined {
  const message = restorePhotoKeyboardWords(input.normalize("NFC")).trim();
  const value = compact(message);
  // A continuation such as “JPG 정리하고 사진 분류” has two independent commands.
  const clauses = message.split(/(?:하고\s*나서\s*|하고\s*|한\s*뒤\s*|한\s*다음\s*|\s+(?:그리고|후)\s+)/u);
  const tasks = [...new Set(clauses.flatMap(detectTasks))];
  if (!tasks.length) return;
  if (/^(?:사진|직접)셀렉(?:하고|한뒤|한후)(?:raw|원본|로우)매칭/u.test(value)) return;
  if (/화면(?:을)?열|기능(?:을)?열|창(?:을)?열/u.test(value) && !tasks.includes("classification-review")) return;
  if (/견적서|계약서|콘티|\.pdf\b|엑셀|동영상/u.test(message) && !matches(value, [...words.raw, ...words.jpg, "사진", "bridge", "브릿지"])) return;

  const rating = message.match(ratingExpression);
  const selectedColors = (Object.keys(words.colors) as BridgePhotoColor[]).filter((color) => matches(value, words.colors[color]));
  const selectedColor = selectedColors[0];
  const source = matches(value, ["둘다", "올리비아어도비", "어도비올리비아"]) ? "both"
    : matches(value, ["어도비", "adobe"]) ? "adobe" : matches(value, ["올리비아별", "올리비아라벨"]) ? "olivia" : undefined;
  const filter: BridgePhotoFilter = {
    mode: !tasks.includes("customer-import") && matches(value, words.selection) ? "selection"
      : asksForWholeFolder(message) ? "all" : "auto",
    ...(rating ? { rating: { value: Number(rating[1] ?? rating[2]), atLeast: /이상/u.test(rating[0]) } } : {}),
    ...(selectedColor ? { color: selectedColor } : {}),
    ...(source ? { source } : {}),
  };
  const resize: BridgePhotoOptions = {};
  if (tasks.includes("resize")) {
    const size = message.match(sizeExpression);
    const quality = message.match(qualityExpression);
    resize.longEdge = size ? Number(size[1] ?? size[2]) : 4000;
    resize.quality = quality ? Number(quality[1]) : 95;
  }
  const rename: BridgePhotoOptions = {};
  if (tasks.includes("rename")) {
    const sequence = message.match(namedSequenceExpression);
    const pattern = message.match(patternExpression);
    const prefix = message.match(prefixExpression);
    const startNumber = message.match(startNumberExpression);
    if (pattern) rename.pattern = pattern[1] ?? pattern[2];
    if (prefix) rename.prefix = prefix[1] ?? prefix[2];
    if (sequence && !pattern && !prefix) {
      rename.pattern = `${sequence[1]}_{n}`;
      rename.startNumber = Number(sequence[2]);
      rename.digits = sequence[2].length;
    } else if (startNumber) {
      rename.startNumber = Number(startNumber[1] ?? startNumber[2]);
    }
  }
  const request = tasks.map((task): BridgePhotoTask => ({
    task, filter,
    options: task === "resize" ? resize : task === "rename" ? rename : task === "classification"
      ? { classification: value.includes("연출") ? "연출" : value.includes("프로필") ? "프로필" : "all" }
      : {},
  }));
  if (matches(value, words.cancel)) return { kind: "cancel", tasks: request };
  if (matches(value, words.question) || /[?？]$/u.test(message)) return { kind: "question", tasks: request };
  const distinctRatings = new Set(Array.from(message.matchAll(new RegExp(ratingExpression.source, "giu")),
    (match) => `${match[1] ?? match[2]}:${match[0].includes("이상")}`));
  if (selectedColors.length > 1 || distinctRatings.size > 1) {
    return { kind: "invalid", tasks: request, message: "작업에 적용할 별점과 컬러 조건을 각각 하나씩 알려 주세요." };
  }
  if (resize.longEdge !== undefined && (resize.longEdge < 1 || resize.longEdge > 25_000)
    || resize.quality !== undefined && (resize.quality < 1 || resize.quality > 100)) {
    return { kind: "invalid", tasks: request, message: "긴 변은 1~25,000px, 품질은 1~100 사이로 알려 주세요." };
  }
  if (!rating && /(?:별점?|★|스타|점)\s*\d|\d+\s*(?:점|별|★|스타)(?![\p{L}\p{N}])/u.test(message)) {
    return { kind: "invalid", tasks: request, message: "별점은 1~5 사이로 알려 주세요." };
  }
  return { kind: "execute", tasks: request };
}
