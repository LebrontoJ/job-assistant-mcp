import { SKILLS } from '../server/jd.js';
import { normalizeSubject } from '../profile/timeline.js';

/** Duration verification is separate from counts/metrics that quotes may directly establish. */
export function isDurationRequirement(text: string): boolean {
  return /\b\d+(?:\.\d+)?\s*\+?\s*(?:years?|yrs?|months?)\b/i.test(text)
    || /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|hundred|several|multiple|a few|a|an)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?\s+(?:years?|yrs?|months?)\b/i.test(text)
    || /\bhalf[- ](?:a[- ])?(?:years?|months?)\b/i.test(text)
    || /(?:\d+|[零一二三四五六七八九十百两数半几多余]+|若干)\s*(?:[-–至到]\s*(?:\d+|[零一二三四五六七八九十百两]+))?\s*(?:年|个月|月)/u.test(text);
}

const EN_NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};
const CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 三 → 3, 十 → 10, 十二 → 12, 二十 → 20. Anything else is unparsed. */
function chineseNumber(s: string): number | undefined {
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  const m = /^([一二两三四五六七八九])?(十)?([一二三四五六七八九])?$/.exec(s);
  if (!m || (!m[2] && m[3]) || s === '') return undefined;
  if (!m[2]) return CN_DIGITS[m[1]!];
  return (m[1] ? CN_DIGITS[m[1]]! : 1) * 10 + (m[3] ? CN_DIGITS[m[3]]! : 0);
}
const VAGUE = /\b(?:several|multiple|a few|many|some)\s+(?:years?|months?)\b|多年|数年|几年|若干年|多个月|数个月/i;

/** Every duration amount in months; a calendar year such as "2023 年" is not a duration. */
function amounts(text: string): number[] | undefined {
  const out: number[] = [];
  let calendar = false;
  const add = (n: number, unit: string) => {
    const years = /^(?:y|年)/i.test(unit);
    if (years && n > 50) { calendar = true; return; }
    out.push(Math.round(years ? n * 12 : n));
  };
  // Each pattern consumes its text so "half a year" is not also read as "a year".
  let rest = text.replace(/\bhalf[- ](?:a[- ])?(years?|months?)\b/gi, (_s, unit: string) => { add(0.5, unit); return ' '; });
  rest = rest.replace(/\b(\d+(?:\.\d+)?)\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*\d+(?:\.\d+)?\s*)?(years?|yrs?|months?)\b/gi, (_s, n: string, unit: string) => { add(Number(n), unit); return ' '; });
  rest = rest.replace(/\b(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:[- ]plus)?\s+(years?|yrs?|months?)\b/gi, (_s, n: string, unit: string) => { add(EN_NUMBERS[n.toLowerCase()]!, unit); return ' '; });
  // "一年半" / "1年半" first, then plain amounts such as "三年以上", "3-5年", "6个月".
  rest = rest.replace(/(\d+|[一二两三四五六七八九十]+)\s*年半/gu, (_s, n: string) => { const v = chineseNumber(n); if (v === undefined) calendar = true; else add(v + 0.5, '年'); return ' '; });
  rest = rest.replace(/半年/gu, () => { add(0.5, '年'); return ' '; });
  for (const m of rest.matchAll(/(\d+(?:\.\d+)?|[零一二两三四五六七八九十]+)\s*(?:[-–~至到]\s*(?:\d+|[一二两三四五六七八九十]+)\s*)?(?:\+|余)?\s*(年|个月)/gu)) {
    const n = chineseNumber(m[1]!);
    if (n === undefined) { calendar = true; continue; }
    add(n, m[2]!);
  }
  return calendar ? undefined : out;
}

const DOMAIN_TERMS = ['backend', 'back-end', 'back end', 'server-side', 'frontend', 'front-end', 'front end', 'fullstack', 'full-stack', 'full stack',
  'cloud', 'data', 'machine learning', 'devops', 'ai', 'llm', 'kubernetes', 'k8s', 'golang', 'postgres', 'nodejs',
  '后端', '服务端', '前端', '全栈', '云计算', '云原生', '云', '数据', '机器学习', '运维', '大模型', '人工智能'];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Finds subjects in the requirement. Short Latin terms ("Go", "REST", "AWS") only count when
 * written with a capital, so ordinary words such as "go" or "rest" are not read as skills.
 */
export function findSubjects(text: string, vocabulary: Iterable<string> = []): string[] {
  const found = new Set<string>();
  const terms = new Set([...SKILLS.map(s => s.toLowerCase()), ...DOMAIN_TERMS, ...[...vocabulary].map(v => v.toLowerCase())]);
  // Longest first, so "machine learning" wins over "learning" and "node.js" over "node".
  const ordered = [...terms].sort((a, b) => b.length - a.length);
  let remaining = text;
  for (const term of ordered) {
    if (/\p{Script=Han}/u.test(term)) {
      if (remaining.includes(term)) { found.add(normalizeSubject(term)); remaining = remaining.split(term).join(' '); }
      continue;
    }
    const short = /^[a-z]{1,4}$/.test(term);
    const re = new RegExp(`(?<![A-Za-z0-9])${escape(term)}(?![A-Za-z0-9+#])`, short ? 'g' : 'gi');
    const hits = [...remaining.matchAll(short ? new RegExp(re.source, 'gi') : re)].filter(m => !short || /[A-Z]/.test(m[0]));
    if (hits.length) { found.add(normalizeSubject(term)); remaining = remaining.replace(new RegExp(re.source, 'gi'), ' '); }
  }
  return [...found];
}

export interface DurationRequirement {
  /** Required months, or null when the amount is vague ("several years") or ambiguous. */
  minMonths: number | null;
  /** Skills/domains it applies to; empty means overall professional experience. */
  subjects: string[];
  /** "Python or Go": any subject counts. Otherwise every subject must apply to the same work. */
  match: 'all' | 'any';
}

/** Parses a duration requirement. Returns null when the text sets no duration. */
export function parseDurationRequirement(text: string, vocabulary: Iterable<string> = []): DurationRequirement | null {
  if (!isDurationRequirement(text)) return null;
  const subjects = findSubjects(text, vocabulary);
  const match = subjects.length > 1 && /\bor\b|或|\//i.test(text) ? 'any' : 'all';
  const values = VAGUE.test(text) ? undefined : amounts(text);
  // Several different amounts ("3 years overall, 2 years of Go") cannot be attributed safely.
  const minMonths = values?.length && new Set(values).size === 1 ? values[0]! : null;
  return { minMonths, subjects, match };
}
