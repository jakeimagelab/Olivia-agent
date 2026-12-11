import { jakeimageSingleItems, packageOptions, packages, singleItems } from "@/lib/quote/quoteCatalog";

/** The parser keeps the user's words separate from the catalog slot used to price or display them. */
export type ParsedQuoteItem = {
  name: string;
  note: string | null;
  details: string[];
  amount: number | null;
  quantity: number;
  free: boolean;
  groupLabel: string | null;
};

export type ParsedQuoteRequest = {
  clientName: string | null;
  titleSuffix: string | null;
  isEvent: boolean;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  emailCorrectedFrom: string | null;
  items: ParsedQuoteItem[];
  discount: { label: string | null; type: "percent" | "amount"; value: number } | null;
  fixedTotal: number | null;
  roundDownUnit: number | null;
  checkTotal: number | null;
  shootDate: string | null;
  itemPricesHidden: boolean;
  vatIncluded?: boolean;
  taxMode: "separate" | "included" | "excluded";
  /** Existing payment-term support stays explicit; it is unrelated to quote parsing defaults. */
  depositRate: number | null;
  memo: string | null;
  unparsedLines: string[];
  needsInterpretation?: boolean;
};

type CatalogEntry = { id: string; name: string; price: number; package?: boolean };

const EVENT_PATTERN = /(행사|이벤트|기념|주년|세미나|학회|심포지엄|학술대회|개원식|창립|워크숍|오픈식|웨딩|결혼|예식|돌잔치|돌|환갑|칠순|고희|약혼|상견례|졸업|입학)/i;
const EVENT_TOKEN = /(행사|이벤트|기념|주년|세미나|학회|심포지엄|학술대회|개원식|창립|워크숍|오픈식|웨딩|결혼|예식|돌잔치|돌|환갑|칠순|고희|약혼|상견례|졸업|입학)/i;
const CONTENT_HEADING = /^(?:내용은?|아래와\s*같이|다음과\s*같이)$/;
const PHONE = /^0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}$/;
const CONTACT = /^(?=.{2,20}$)[가-힣A-Za-z][가-힣A-Za-z\s]*(?:대표|원장|팀장|실장|매니저|담당자|이사|부장|과장)?님$/;
const EXTERNAL_ITEM = /(헤어\s*메이크업|메이크업|헤메|모델\s*섭외|모델료|섭외|외주)/i;
const AMOUNTLESS_ITEM = /(프로필|연출|컨셉|인테리어|외관|영상|스케치|단체)/i;
const SERVICE_HEADING = /^(?:서비스(?:\s*항목)?|혜택|서비스\s*\/\s*혜택|서비스\s*및\s*혜택|무료\s*제공)\s*[:：]?$/i;
const BLANK_CONTACT_INSTRUCTION = /(?:공란|비워|빈칸|없음).*(?:연락처|전화|메일|이메일)|(?:연락처|전화|메일|이메일).*(?:공란|비워|빈칸|없음)/i;
const ITEM_PRICES_HIDDEN_INSTRUCTION = /(항목별로\s*나눌\s*필요\s*없|항목별\s*금액\s*없이|총액만)/i;
const RETRY_INSTRUCTION = /(?:견적|견적서).*(?:다시|재시도|한번\s*더|다시\s*만들어|다시\s*해)/i;
const QUANTITY_UNIT = "개장점벌세트부본";
const VAT_TERM = String.raw`(?:부가\s*(?:가치\s*)?세|VAT)\s*[:：]?\s*(포함|별도|제외|없음)`;
const VAT_DIRECTIVE = new RegExp(`^${VAT_TERM}$`, "iu");
const VAT_IN_TEXT = new RegExp(VAT_TERM, "giu");
const QUOTE_FIELD = /^(고객\s*명|촬영\s*내용|촬영\s*비)(?:\s*[:：]\s*|\s+)(.+)$/u;
const QUOTE_FIELD_SEPARATOR = /[ \t]+\/[ \t]+(?=(?:고객\s*명|촬영\s*(?:일|내용|비)|부가\s*(?:가치\s*)?세|VAT|잔금|선금|계약금))/iu;
const CATALOG: CatalogEntry[] = [
  ...packages.map((entry) => ({ ...entry, package: true })),
  ...singleItems,
  ...packageOptions,
  ...jakeimageSingleItems,
];

function normalized(value: string) {
  return value.normalize("NFC").toLocaleLowerCase("ko-KR").replace(/[\s_\-]+/g, "");
}

function stripLeader(value: string) {
  let line = value.trim();
  let before = "";
  while (line !== before) {
    before = line;
    line = line.replace(/^(?:[*•\-·>]+)\s*/, "");
    line = line.replace(/^(?:\d+[.)]|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳])\s*/, "");
    line = line.replace(/^(?:내용은?|아래와\s*같이|다음과\s*같이)\s*/, "");
    line = line.trimStart();
  }
  return line.trim();
}

export function quoteSourceLines(text: string) {
  const lines = text.split(/\r\n?|\n/u);
  return (/(?:^|[\s/])고객\s*명(?:[\s:：])/u.test(text)
    ? lines.flatMap((line) => line.split(QUOTE_FIELD_SEPARATOR))
    : lines).map((line) => line.trim()).filter(Boolean);
}

function namedQuoteFields(lines: string[]) {
  return new Map(lines.flatMap((line) => {
    const match = QUOTE_FIELD.exec(stripLeader(line));
    return match ? [[match[1].replace(/\s+/gu, ""), { value: match[2].trim(), line }] as const] : [];
  }));
}

export function isLabeledQuoteRequest(text: string) {
  const fields = namedQuoteFields(quoteSourceLines(text));
  return fields.has("고객명") && fields.has("촬영내용") && fields.has("촬영비");
}

function withoutCommandPunctuation(value: string) {
  return value.trim().replace(/[요!?.~…^\s]+$/u, "").trim();
}

function isCreateCommand(value: string) {
  const line = withoutCommandPunctuation(value);
  return /(만들어줘|만들어|만들자|해줘|해주세요|부탁해|부탁드려|줘|결정|적용)/u.test(line);
}

function isInstruction(value: string) {
  return isCreateCommand(value)
    || BLANK_CONTACT_INSTRUCTION.test(value)
    || ITEM_PRICES_HIDDEN_INSTRUCTION.test(value)
    || RETRY_INSTRUCTION.test(value)
    || /(?:할인|절삭|총\s*(?:금액|액|촬영|합계|\d)|합계|잔금|계약금|선금)/.test(value);
}

function moneyFromToken(raw: string, unit: string | undefined) {
  const numeric = Number(raw.replaceAll(",", ""));
  if (!Number.isFinite(numeric)) return null;
  if (unit === "원") return Math.round(numeric);
  return Math.round(numeric * 10_000);
}

type Money = { amount: number; start: number; end: number; raw: string };

function moneyMatches(line: string): Money[] {
  const explicit = /(?<!\d)(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(만원|만|원)/g;
  return [...line.matchAll(explicit)].flatMap((match) => {
    const amount = moneyFromToken(match[1], match[2]);
    if (amount === null || match.index === undefined) return [];
    return [{ amount, start: match.index, end: match.index + match[0].length, raw: match[0] }];
  });
}

function findMoney(line: string): Money | null {
  const explicit = moneyMatches(line);
  if (explicit.length) return explicit[explicit.length - 1];
  const bare = /(?:^|\s)(\d{1,4})\s*$/.exec(line);
  if (!bare || bare.index === undefined) return null;
  const amount = moneyFromToken(bare[1], undefined);
  return amount === null ? null : {
    amount,
    start: bare.index + bare[0].indexOf(bare[1]),
    end: bare.index + bare[0].length,
    raw: bare[1],
  };
}

function catalogMatch(line: string): CatalogEntry | null {
  const source = normalized(line).replace(/서비스|무료|무상/g, "");
  const matches = CATALOG
    .filter((entry) => normalized(entry.name).length >= 3 && source.includes(normalized(entry.name)))
    .sort((left, right) => normalized(right.name).length - normalized(left.name).length);
  return matches[0] ?? null;
}

function cataloguePersonAddition(line: string) {
  const match = /(?:의료진\s*)?프로필\s*(\d+)\s*(?:명|인)?\s*추가/.exec(line);
  if (!match) return null;
  return { quantity: Math.max(1, Number(match[1]) || 1), amount: 250_000 };
}

function noteAfterAmount(value: string) {
  const match = /^\(([^()]*)\)/.exec(value.trim());
  return match?.[1].trim() || null;
}

function normalItem(input: { name: string; note?: string | null; amount: number | null; quantity?: number; free?: boolean; groupLabel: string | null }): ParsedQuoteItem | null {
  const name = input.name.trim();
  if (!name) return null;
  return {
    name,
    note: input.note ?? null,
    details: [],
    amount: input.free ? 0 : input.amount,
    quantity: Math.max(1, input.quantity ?? 1),
    free: Boolean(input.free),
    groupLabel: input.groupLabel,
  };
}

/** Quantity is parsed only from `x N` or `N개 = 개당 ...`, never from prose such as 3회 방문. */
function itemFromLine(line: string, groupLabel: string | null, hasPackage = false): ParsedQuoteItem | null {
  const free = /(?:서비스|무료|무상)\s*$/i.test(line);
  const withoutFree = line.replace(/\s*(?:서비스|무료|무상)\s*$/i, "").trim();

  const each = new RegExp(`^(.*?)\\s+(\\d+)\\s*([${QUANTITY_UNIT}])\\s*=\\s*(?:개당|장당|점당|1개당|각|each)\\s*([\\d,.]+)\\s*(만원|만|원)$`, "i").exec(withoutFree);
  if (each) {
    const amount = moneyFromToken(each[4], each[5]);
    return normalItem({ name: each[1], amount, quantity: Number(each[2]), free, groupLabel });
  }

  const multiplied = /(?:×|x)\s*(\d+)/i.exec(withoutFree);
  const withoutMultiplier = multiplied ? withoutFree.replace(/\s*(?:×|x)\s*\d+/i, " ").trim() : withoutFree;
  const money = findMoney(withoutMultiplier);
  if (money) {
    const name = withoutMultiplier.slice(0, money.start).trim();
    const tail = withoutMultiplier.slice(money.end).trim();
    return normalItem({ name, note: noteAfterAmount(tail), amount: money.amount, quantity: multiplied ? Number(multiplied[1]) : 1, free, groupLabel });
  }

  const addition = cataloguePersonAddition(withoutFree);
  if (addition) return normalItem({ name: withoutFree, amount: addition.amount, quantity: addition.quantity, free, groupLabel });
  const catalog = catalogMatch(withoutFree);
  if (catalog) {
    const amount = normalized(withoutFree).includes(normalized("포인트영상")) && hasPackage ? 800_000 : catalog.price;
    return normalItem({ name: withoutFree, amount, free, groupLabel });
  }
  if (free || EXTERNAL_ITEM.test(withoutFree)) return normalItem({ name: withoutFree, amount: null, free, groupLabel });
  return null;
}

export function correctedEmail(raw: string) {
  const markdown = /\[[^\]]*\]\(mailto:([^\s)]+)\)/i.exec(raw);
  const extracted = markdown?.[1] || raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  if (!extracted) return null;
  const [local, ...domainParts] = extracted.trim().split("@");
  const domain = domainParts.join("@").toLocaleLowerCase("en-US");
  if (!local || !domain) return null;
  const corrections: Record<string, string> = {
    gamil: "gmail.com", "gamil.com": "gmail.com", gmial: "gmail.com", "gmial.com": "gmail.com", gmai: "gmail.com", "gmai.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com",
    "naver.con": "naver.com", "nver.com": "naver.com", "daum.ent": "daum.net", "hanmail.ent": "hanmail.net",
    hotmial: "hotmail", "hotmial.com": "hotmail.com", "yahoo.co": "yahoo.com",
  };
  const correctedDomain = corrections[domain] ?? domain;
  const email = `${local}@${correctedDomain}`;
  return { email, correctedFrom: email === extracted ? null : extracted };
}

export function quoteClientNameWithoutTitle(value: string) {
  return value.trim().replace(/\s*견적서\s*$/iu, "").replace(/\s+브랜드\s*촬영\s*$/iu, "").trim();
}

function validClientCandidate(value: string) {
  const candidate = quoteClientNameWithoutTitle(value);
  if (isInstruction(value) || RETRY_INSTRUCTION.test(value)) return null;
  return candidate.length >= 2 && /[가-힣A-Za-z0-9]/.test(candidate) ? candidate : null;
}

function firstLineDocumentClient(value: string, document: "quote" | "contract") {
  const pattern = document === "contract"
    ? /^(.+?)\s*계약서\s*(?:좀\s*)?(?:만들어|작성해|뽑아|부탁|생성해)/u
    : /^(.+?)\s*견적서?\s*(?:좀\s*)?(?:만들어|작성해|뽑아|부탁)/u;
  const match = pattern.exec(value.trim());
  if (!match) return null;
  const candidate = match[1].trim().replace(/^[\s,.;:!?~]+|[\s,.;:!?~]+$/gu, "");
  return validClientCandidate(candidate);
}

function koreaDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((entry) => entry.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}

function validIsoDate(year: number, month: number, day: number) {
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function shootDateFromLine(line: string, now = new Date(), previous: string | null = null, currentYear = false) {
  const match = /^(?:촬영일|촬영\s*일정)\s*[:：은는]?\s*(.+)$/u.exec(line);
  if (!match) return undefined;
  const value = match[1].trim();
  const explicit = /^(\d{4})[-.]\s*(\d{1,2})[-.]\s*(\d{1,2})(?:일)?(?:로)?$/u.exec(value);
  if (explicit) return validIsoDate(Number(explicit[1]), Number(explicit[2]), Number(explicit[3]));
  const partial = /^(\d{1,2})\s*(?:월|\/)\s*(\d{1,2})\s*일?(?:로)?$/u.exec(value);
  const current = koreaDateParts(now);
  if (!partial) {
    const dayOnly = /^(\d{1,2})\s*일(?:로)?$/u.exec(value);
    if (!dayOnly || !previous) return null;
    const [year, month] = previous.split("-").map(Number);
    return validIsoDate(year, month, Number(dayOnly[1]));
  }
  const month = Number(partial[1]);
  const day = Number(partial[2]);
  const year = currentYear || month > current.month || (month === current.month && day >= current.day)
    ? current.year
    : current.year + 1;
  return validIsoDate(year, month, day);
}

function strictFixedTotal(line: string) {
  const match = /^(?:전체\s*금액|총\s*금액|총\s*액|합계\s*금액|전체|총|합계)\s*[:：은는]?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(만\s*원|만|원)?(.*)$/u.exec(line);
  if (!match) return null;
  const tail = match[3].trim().replace(/^[,，·]\s*/u, "").replace(/[.!。]+$/u, "").trim().replace(/^\((.*)\)$/u, "$1").trim();
  if (tail && !VAT_DIRECTIVE.test(tail)) return null;
  return moneyFromToken(match[1], match[2]);
}

export function explicitQuoteTaxMode(value: string): ParsedQuoteRequest["taxMode"] | null {
  const mode = [...value.matchAll(VAT_IN_TEXT)].at(-1)?.[1];
  if (!mode) return null;
  if (mode === "포함") return "included";
  return mode === "별도" ? "separate" : "excluded";
}

function isExplanatoryDetailLine(line: string) {
  return /^\([^)]*\)/u.test(line) || /[,，]/u.test(line) || /^\d+\s*회/u.test(line);
}

function titleDataFromClientLine(line: string) {
  const withoutQuote = line.replace(/\s*견적서\s*$/i, "").trim();
  const event = EVENT_TOKEN.exec(withoutQuote);
  if (!event || !/견적서\s*$/i.test(line)) return null;
  const numberedEvent = /\d+\s*(?:주년|돌|환갑|칠순|고희)/i.exec(withoutQuote);
  const splitAt = numberedEvent && numberedEvent.index <= event.index ? numberedEvent.index : event.index;
  const client = validClientCandidate(withoutQuote.slice(0, splitAt));
  // 숫자+행사 단위는 원문 전체를 보존한다. 일반 행사(웨딩 등)는 기존 suffix 규칙을 유지한다.
  const suffix = numberedEvent ? withoutQuote : withoutQuote.slice(event.index).trim();
  return client && suffix ? { client, suffix } : null;
}

type QuoteDirectives = Pick<ParsedQuoteRequest, "itemPricesHidden" | "taxMode" | "depositRate" | "discount" | "fixedTotal" | "checkTotal" | "roundDownUnit">;

function parseDirective(line: string, result: QuoteDirectives) {
  if (ITEM_PRICES_HIDDEN_INSTRUCTION.test(line)) result.itemPricesHidden = true;
  result.taxMode = explicitQuoteTaxMode(line) ?? result.taxMode;
  const roundDown = /(\d[\d,]*)\s*원?\s*미만\s*절삭/.exec(line);
  if (roundDown) result.roundDownUnit = Number(roundDown[1].replaceAll(",", ""));
  if (/만원\s*미만\s*절삭/.test(line)) result.roundDownUnit = 10_000;

  const split = /(?:선금|계약금)\s*\/\s*잔금\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%?\s*[:/：]\s*(\d+(?:\.\d+)?)\s*%?/u.exec(line);
  const deposit = /(?:선금|계약금)(?:은|이)?\s*(\d+(?:\.\d+)?)\s*%/.exec(line);
  const balance = /잔금(?:은|이)?\s*(\d+(?:\.\d+)?)\s*%/.exec(line);
  if (deposit) result.depositRate = Number(deposit[1]);
  if (balance) result.depositRate = 100 - Number(balance[1]);
  if (split && Number(split[1]) + Number(split[2]) === 100) result.depositRate = Number(split[1]);

  const amounts = moneyMatches(line);
  const percent = /(.*?)\s*(\d+(?:\.\d+)?)\s*%\s*할인/.exec(line);
  const fixed = /총\s*금액\s*([^\n]*?)\s*(?:으로\s*)?결정/.exec(line);
  if (fixed) {
    const price = findMoney(fixed[1]);
    if (price) result.fixedTotal = price.amount;
  }

  if (percent) {
    result.discount = { label: percent[1].trim().replace(/(?:으로|로)$/, "") || null, type: "percent", value: Number(percent[2]) };
  } else {
    const amountDiscount = /^(.*?)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(만원|만|원)\s*할인/.exec(line);
    if (amountDiscount) {
      const value = moneyFromToken(amountDiscount[2], amountDiscount[3]);
      if (value !== null) result.discount = { label: amountDiscount[1].trim() || null, type: "amount", value };
    }
  }

  if (/(?:총\s*(?:금액|액|촬영|합계|\d)|합계)/.test(line) && !fixed) {
    // In an instruction with discount + result, the last amount is the check total, never another discount.
    const total = amounts[amounts.length - 1];
    if (total) result.checkTotal = total.amount;
  }
}

/** Validate amounts and payment instructions without doing a second reading of the quote. */
export function readQuoteDirectives(text: string) {
  const result: QuoteDirectives = {
    taxMode: "separate", depositRate: null, fixedTotal: null, checkTotal: null, discount: null, roundDownUnit: null, itemPricesHidden: false,
  };
  let hasItemPrice = false;
  for (const raw of quoteSourceLines(text)) {
    const line = stripLeader(raw);
    const total = strictFixedTotal(line);
    if (total !== null) {
      result.fixedTotal = total;
      result.taxMode = explicitQuoteTaxMode(line) ?? result.taxMode;
    } else if (isInstruction(line) || VAT_DIRECTIVE.test(line)) {
      parseDirective(line, result);
    } else {
      const field = QUOTE_FIELD.exec(line);
      if (field ? field[1].replace(/\s+/gu, "") === "촬영비" && Boolean(findMoney(field[2]))
        : (Boolean(findMoney(line)) && !PHONE.test(line) && !line.includes("@") && !/^촬영\s*일/u.test(line))) {
        hasItemPrice = true;
      }
    }
  }
  return { ...result, totalOnly: result.fixedTotal !== null && !hasItemPrice };
}

function isPaidItemLine(line: string) {
  return Boolean(findMoney(line) || catalogMatch(line));
}

export function hasUnpricedQuoteBundle(request: Pick<ParsedQuoteRequest, "fixedTotal" | "items">) {
  return request.fixedTotal !== null && request.items.some((item) => !item.free)
    && request.items.every((item) => item.free || item.amount === null);
}

export function parseQuoteRequest(text: string, now = new Date(), document: "quote" | "contract" = "quote"): ParsedQuoteRequest {
  const result: ParsedQuoteRequest = {
    clientName: null, titleSuffix: null, isEvent: false, contactName: null, phone: null, email: null,
    emailCorrectedFrom: null, items: [], discount: null, fixedTotal: null, roundDownUnit: null, checkTotal: null,
    shootDate: null, itemPricesHidden: false, taxMode: "separate",
    depositRate: null, memo: null, unparsedLines: [],
  };
  const sourceLines = quoteSourceLines(text);
  const lines = sourceLines.map(stripLeader);
  const fields = namedQuoteFields(sourceLines);
  const namedClient = fields.get("고객명");
  const scope = fields.get("촬영내용");
  const fee = fields.get("촬영비");
  const labeled = Boolean(namedClient && (scope || fee));
  if (namedClient) result.clientName = validClientCandidate(namedClient.value);
  if (labeled && scope) {
    const price = fee ? findMoney(fee.value) : null;
    const interior = /인테리어/u.test(scope.value) && /외관/u.test(scope.value);
    const item = normalItem({ name: interior ? "인테리어 촬영" : scope.value, amount: price?.amount ?? null, groupLabel: null });
    if (item) {
      if (interior) item.details.push(scope.value);
      result.items.push(item);
    }
    if (fee && (!price || !item)) result.unparsedLines.push(fee.line);
  } else if (labeled && fee) {
    result.unparsedLines.push(fee.line);
  }
  let groupLabel: string | null = null;
  let serviceSection = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const nextLine = lines[index + 1];

    if (/^\[수정 요청\]$/u.test(line)) continue;
    if (QUOTE_FIELD.test(line)) continue;
    if (labeled && index === 0 && result.clientName && line.startsWith(result.clientName + " ") && !isInstruction(line)) {
      const heading = line.slice(result.clientName.length).trim();
      if (heading) result.items[0]?.details.unshift(heading);
      continue;
    }

    if (index === 0) {
      const client = firstLineDocumentClient(line, document);
      if (client) {
        result.clientName = client;
        continue;
      }
    }

    const parsedShootDate = shootDateFromLine(line, now, result.shootDate, labeled);
    if (parsedShootDate !== undefined) {
      result.shootDate = parsedShootDate;
      if (!parsedShootDate && !/미정|미확정|추후|없음|비워/u.test(line)) {
        result.needsInterpretation = true;
        if (labeled) result.unparsedLines.push(sourceLines[index]);
      }
      continue;
    }

    if (SERVICE_HEADING.test(line)) {
      serviceSection = true;
      groupLabel = null;
      continue;
    }

    const fixedTotal = strictFixedTotal(line);
    if (fixedTotal !== null) {
      result.fixedTotal = fixedTotal;
      result.taxMode = explicitQuoteTaxMode(line) ?? result.taxMode;
      serviceSection = false;
      continue;
    }

    // Commands are instructions, never clients. Their remaining fragments are intentionally discarded.
    if (isInstruction(line) || VAT_DIRECTIVE.test(line)) {
      serviceSection = false;
      parseDirective(line, result);
      continue;
    }
    if (CONTENT_HEADING.test(line)) continue;
    if (PHONE.test(line)) {
      result.phone = line.replace(/\s/g, "");
      continue;
    }
    if (line.includes("@")) {
      const parsed = correctedEmail(line);
      if (parsed) {
        result.email = parsed.email;
        result.emailCorrectedFrom = parsed.correctedFrom;
        continue;
      }
    }

    if (serviceSection && isPaidItemLine(line)) serviceSection = false;

    if (result.clientName && result.items.length === 0 && !findMoney(line) && line.startsWith(result.clientName)) {
      // 고객명 다음의 "고객명 사진/영상 촬영" 같은 줄은 문서 주제를 설명할 뿐 항목이 아니다.
      continue;
    }

    if (serviceSection) {
      const serviceItem = normalItem({ name: line, amount: 0, free: true, groupLabel: null });
      if (serviceItem) result.items.push(serviceItem);
      continue;
    }

    if (result.items.length > 0 && isExplanatoryDetailLine(line) && !findMoney(line)) {
      result.items[result.items.length - 1].details.push(line);
      continue;
    }

    if (!result.clientName && result.items.length === 0) {
      const eventTitle = titleDataFromClientLine(line);
      if (eventTitle) {
        result.clientName = eventTitle.client;
        result.titleSuffix = eventTitle.suffix;
        result.isEvent = true;
        continue;
      }
      if (!findMoney(line) && !AMOUNTLESS_ITEM.test(line)) {
        const candidate = validClientCandidate(line);
        if (candidate) {
          result.clientName = candidate;
          continue;
        }
      }
    }

    const item = itemFromLine(line, groupLabel, result.items.some((entry) => /패키지/.test(entry.name)))
      ?? (AMOUNTLESS_ITEM.test(line) ? normalItem({ name: line, amount: null, groupLabel }) : null);
    if (item) {
      result.items.push(item);
      continue;
    }
    if (CONTACT.test(line)) {
      result.contactName = line;
      continue;
    }
    // Before the first item an amountless line is the customer/title candidate, not a group
    // heading. This prevents `양재선변호사님(민정님) 웨딩촬영 ... 견적서` from becoming
    // an "액자 추가 건" style grouping label simply because the next line has a price.
    if (!/^\d+\s*회/.test(line) && !findMoney(line) && nextLine && !isInstruction(nextLine) && isPaidItemLine(nextLine)) {
      groupLabel = line;
      continue;
    }
    if (result.items.length > 0) {
      result.items[result.items.length - 1].details.push(line);
      result.needsInterpretation = true;
      continue;
    }
    result.unparsedLines.push(sourceLines[index]);
  }

  const source = lines.join(" ");
  result.isEvent = result.isEvent || EVENT_PATTERN.test(source) || result.items.some((item) => /스케치\s*촬영/.test(item.name));
  if (hasUnpricedQuoteBundle(result)) result.itemPricesHidden = true;
  return result;
}

export function quoteCreationTargetFromRequest(text: string): string | null {
  const request = parseQuoteRequest(text);
  return request.clientName && (request.items.length > 0 || request.fixedTotal !== null) ? request.clientName : null;
}
