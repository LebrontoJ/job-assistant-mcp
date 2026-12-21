import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * A user-declared employment timeline. Durations are computed from it deterministically;
 * a model may judge what an entry is about, never how long it lasted.
 */
const YEAR = /^(\d{4})$/;
const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DateField = z.string().regex(/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/, 'Use YYYY or YYYY-MM');
export const ENTRY_TYPES = ['full_time', 'part_time', 'contract', 'internship', 'side_project'] as const;
/** Types counted as professional experience. Internships and side projects are listed separately. */
export const PROFESSIONAL: ReadonlySet<EntryType> = new Set(['full_time', 'part_time', 'contract']);
export type EntryType = typeof ENTRY_TYPES[number];

export const TimelineEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use a short lowercase id'),
  org: z.string().trim().min(1).max(200),
  role: z.string().trim().min(1).max(200),
  start: DateField,
  end: z.union([DateField, z.literal('present')]),
  type: z.enum(ENTRY_TYPES),
  /** Required for part-time work: the share of a full-time load, e.g. 0.5. */
  fte: z.number().gt(0).max(1).optional(),
  skills: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  domains: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  /** Where the entry is described in the profile, e.g. "resume.md#Experience > Backend Engineer". */
  source: z.string().max(300).optional(),
}).strict().superRefine((e, ctx) => {
  if (e.type === 'part_time' && e.fte === undefined) ctx.addIssue({ code: 'custom', path: ['fte'], message: 'part_time entries need fte' });
  if (e.type !== 'part_time' && e.fte !== undefined && e.fte !== 1) ctx.addIssue({ code: 'custom', path: ['fte'], message: 'fte applies to part_time entries only' });
  const valid = (d: string) => YEAR.test(d) || YEAR_MONTH.test(d);
  if (e.end !== 'present' && valid(e.start) && valid(e.end) && bounds(e.end).max < bounds(e.start).min) ctx.addIssue({ code: 'custom', path: ['end'], message: 'end is before start' });
});
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

export const TimelineSchema = z.object({
  /** The user declares every job is listed; only then may a duration be reported as not met. */
  complete: z.boolean().default(false),
  entries: z.array(TimelineEntrySchema).max(200),
}).strict().superRefine((t, ctx) => {
  const ids = t.entries.map(e => e.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['entries'], message: 'Duplicate entry id' });
});
export type Timeline = z.infer<typeof TimelineSchema>;

/** Month index (year * 12 + month - 1). A bare year spans January to December. */
function bounds(value: string): { min: number; max: number } {
  const ym = YEAR_MONTH.exec(value);
  if (ym) { const i = Number(ym[1]) * 12 + Number(ym[2]) - 1; return { min: i, max: i }; }
  const y = YEAR.exec(value);
  if (!y) throw new Error(`Invalid timeline date: ${value}`);
  return { min: Number(y[1]) * 12, max: Number(y[1]) * 12 + 11 };
}
export const monthIndex = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();
export const formatMonth = (i: number) => `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`;

/** The shortest and longest month spans an entry may cover, both inclusive and clipped to asOf. */
export function entrySpan(e: TimelineEntry, asOf: number): { shortest?: [number, number]; longest?: [number, number] } {
  const start = bounds(e.start);
  const end = e.end === 'present' ? { min: asOf, max: asOf } : bounds(e.end);
  const clip = (from: number, to: number): [number, number] | undefined => {
    const last = Math.min(to, asOf);
    return from > last ? undefined : [from, last];
  };
  // Latest possible start to earliest possible end; "2022–2022" is still at least one month.
  return { shortest: clip(start.max, Math.max(start.max, end.min)), longest: clip(start.min, end.max) };
}

/** Aliases bring JD wording and timeline tags onto one vocabulary. */
const ALIASES: Record<string, string> = {
  k8s: 'kubernetes', golang: 'go', postgres: 'postgresql', pg: 'postgresql', js: 'javascript', ts: 'typescript',
  nodejs: 'node.js', node: 'node.js', 'node js': 'node.js', py: 'python', ml: 'machine learning', 'machine-learning': 'machine learning',
  'back-end': 'backend', 'back end': 'backend', 'server-side': 'backend', '后端': 'backend', '服务端': 'backend',
  'front-end': 'frontend', 'front end': 'frontend', '前端': 'frontend',
  'full-stack': 'fullstack', 'full stack': 'fullstack', '全栈': 'fullstack',
  '云': 'cloud', '云计算': 'cloud', '云原生': 'cloud', '数据': 'data', '机器学习': 'machine learning', '运维': 'devops',
  '大模型': 'llm', '人工智能': 'ai',
};
export const normalizeSubject = (s: string) => { const t = s.trim().toLowerCase().replace(/\s+/g, ' '); return ALIASES[t] ?? t; };
export const entryTags = (e: TimelineEntry) => new Set([...e.skills, ...e.domains].map(normalizeSubject));
/** Every subject the timeline tags, normalized. */
export const timelineVocabulary = (t: Timeline) => new Set(t.entries.flatMap(e => [...entryTags(e)]));

export interface EntryMonths { id: string; org: string; role: string; start: string; end: string; type: EntryType; months: number }
export interface DurationTotal {
  /** Months certainly covered, after merging overlaps (part-time weighted by fte). */
  minMonths: number;
  /** Months possibly covered when bare years are read at their widest. */
  maxMonths: number;
  /** Professional entries that counted. */
  entries: EntryMonths[];
  /** Matching internships and side projects, shown but not counted. */
  excluded: EntryMonths[];
}

/** Sums months per calendar month, taking the highest load so concurrent work is never double counted. */
function weightedMonths(spans: Array<{ span?: [number, number]; weight: number }>): number {
  const load = new Map<number, number>();
  for (const { span, weight } of spans) if (span) for (let m = span[0]; m <= span[1]; m++) load.set(m, Math.max(load.get(m) ?? 0, weight));
  let total = 0;
  for (const w of load.values()) total += w;
  return total;
}

/**
 * Professional months for entries tagged with every subject, or with any subject when
 * `match` is "any" (all professional entries when there is no subject: overall experience).
 */
export function durationFor(timeline: Timeline, subjects: string[], asOf: Date = new Date(), match: 'all' | 'any' = 'all'): DurationTotal {
  const now = monthIndex(asOf);
  const wanted = subjects.map(normalizeSubject);
  const matching = timeline.entries.filter(e => {
    const tags = entryTags(e);
    return !wanted.length || (match === 'any' ? wanted.some(s => tags.has(s)) : wanted.every(s => tags.has(s)));
  });
  const describe = (e: TimelineEntry): EntryMonths => {
    const { shortest } = entrySpan(e, now);
    return { id: e.id, org: e.org, role: e.role, start: e.start, end: e.end, type: e.type, months: shortest ? shortest[1] - shortest[0] + 1 : 0 };
  };
  const counted = matching.filter(e => PROFESSIONAL.has(e.type));
  const weight = (e: TimelineEntry) => e.type === 'part_time' ? e.fte! : 1;
  return {
    minMonths: Math.floor(weightedMonths(counted.map(e => ({ span: entrySpan(e, now).shortest, weight: weight(e) })))),
    maxMonths: Math.ceil(weightedMonths(counted.map(e => ({ span: entrySpan(e, now).longest, weight: weight(e) })))),
    entries: counted.map(describe),
    excluded: matching.filter(e => !PROFESSIONAL.has(e.type)).map(describe),
  };
}

/** Plain-text rendering used as a quotable evidence source. */
export function renderEntry(e: TimelineEntry): string {
  const tags = [...e.skills, ...e.domains];
  return `${e.role}, ${e.org}, ${e.start} to ${e.end}, ${e.type.replace('_', '-')}${e.fte !== undefined ? ` (fte ${e.fte})` : ''}.${tags.length ? ` Tagged: ${tags.join(', ')}.` : ''}`;
}

export const timelineHash = (t: Timeline | undefined) => t ? createHash('sha256').update(JSON.stringify(t)).digest('hex') : undefined;

export const TIMELINE_FILE = 'timeline.json';
/** Loads PROFILE_DIR/timeline.json. A missing file means no timeline; an invalid one fails loudly. */
export async function loadTimeline(dir: string): Promise<Timeline | undefined> {
  let text: string;
  try { text = await readFile(join(dir, TIMELINE_FILE), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  const parsed = TimelineSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`Invalid ${TIMELINE_FILE}: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return parsed.data;
}
