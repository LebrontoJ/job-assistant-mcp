import { durationFor, renderEntry, timelineVocabulary, type Timeline } from '../profile/timeline.js';
import type { SearchHit } from './evidence.js';
import { parseDurationRequirement, type DurationRequirement } from './duration.js';
import type { AssessedCriterion, DurationCheck, Requirement, VerdictSchema } from './types.js';
import type { z } from 'zod';

type Verdict = z.infer<typeof VerdictSchema>;

/** "3y 10m", "8m", "2y". */
export function formatMonths(months: number): string {
  const y = Math.floor(months / 12), m = months % 12;
  return [y ? `${y}y` : '', m || !y ? `${m}m` : ''].filter(Boolean).join(' ');
}

/** Deterministic duration result for one criterion, or undefined when it sets no duration. */
export function checkDuration(text: string, timeline: Timeline | undefined, asOf: Date): DurationCheck | undefined {
  const vocabulary = timeline ? timelineVocabulary(timeline) : new Set<string>();
  const req = parseDurationRequirement(text, vocabulary);
  return req ? evaluate(req, timeline, asOf, vocabulary) : undefined;
}

/** The JD's overall minimum years (parse_jd minYearsExperience) against all professional work. */
export function checkOverall(minYears: number | null | undefined, timeline: Timeline | undefined, asOf: Date): DurationCheck | undefined {
  if (minYears === null || minYears === undefined) return undefined;
  return evaluate({ minMonths: minYears * 12, subjects: [], match: 'all' }, timeline, asOf, new Set());
}

function evaluate(req: DurationRequirement, timeline: Timeline | undefined, asOf: Date, vocabulary: Set<string>): DurationCheck {
  const base = { requiredMonths: req.minMonths, subjects: req.subjects, match: req.match, entries: [], excluded: [] };
  if (!timeline) return { ...base, status: 'unknown', reason: 'Qualifying duration has not been independently verified: the profile has no timeline.json.' };
  if (req.minMonths === null) return { ...base, status: 'unknown', reason: 'The required duration is vague or ambiguous, so it was not computed.' };
  const untagged = req.subjects.filter(s => !vocabulary.has(s));
  const usable = req.match === 'any' ? req.subjects.filter(s => vocabulary.has(s)) : req.subjects;
  if (untagged.length && (req.match === 'all' || !usable.length)) {
    return { ...base, status: 'unknown', reason: `The timeline does not tag ${untagged.join(', ')}; add the tag to the relevant entries to compute this duration.` };
  }
  const total = durationFor(timeline, usable, asOf, req.match);
  const scope = usable.length ? usable.join(req.match === 'any' ? ' or ' : ' + ') : 'professional experience';
  const span = total.minMonths === total.maxMonths ? formatMonths(total.minMonths) : `${formatMonths(total.minMonths)} to ${formatMonths(total.maxMonths)}`;
  const reason = `Timeline shows ${span} of ${scope} (required ${formatMonths(req.minMonths)}).`;
  const result = { ...base, subjects: usable, minMonths: total.minMonths, maxMonths: total.maxMonths, entries: total.entries, excluded: total.excluded, reason };
  if (total.minMonths >= req.minMonths) return { ...result, status: 'met' };
  if (timeline.complete && total.maxMonths < req.minMonths) return { ...result, status: 'not_met' };
  return { ...result, status: 'below', reason: total.maxMonths >= req.minMonths ? `${reason} Exact months are needed to confirm it.` : reason };
}

/** Checks keyed by criterion id for every duration criterion. */
export function durationChecks(requirements: Requirement[], timeline: Timeline | undefined, asOf: Date): Record<string, DurationCheck> {
  const out: Record<string, DurationCheck> = {};
  for (const r of requirements) for (const c of r.criteria) {
    const check = checkDuration(c.text, timeline, asOf);
    if (check) out[c.id] = check;
  }
  return out;
}

/** Timeline entries relevant to a requirement's duration checks, as quotable sources. */
export function timelineSources(requirement: Requirement, checks: Record<string, DurationCheck>, timeline: Timeline | undefined): SearchHit[] {
  if (!timeline) return [];
  const ids = new Set(requirement.criteria.flatMap(c => [...(checks[c.id]?.entries ?? []), ...(checks[c.id]?.excluded ?? [])].map(e => e.id)));
  return timeline.entries.filter(e => ids.has(e.id)).map(e => ({ id: `timeline#${e.id}`, source: 'timeline.json', heading: `Timeline > ${e.org} > ${e.role}`, text: renderEntry(e) }));
}

/**
 * Merges the model's content judgment with the host duration check. The model never
 * establishes length; a computed duration never raises a content judgment.
 */
export function applyDuration(criterion: AssessedCriterion, check: DurationCheck | undefined): AssessedCriterion {
  if (!check) return criterion;
  const withCheck = { ...criterion, duration: check };
  const note = (verdict: Verdict): AssessedCriterion => ({ ...withCheck, verdict,
    missingInformation: criterion.missingInformation.includes(check.reason) ? criterion.missingInformation : [...criterion.missingInformation, check.reason] });
  if (check.status === 'not_met') return { ...note('contradicted'), reason: `${criterion.reason} ${check.reason}` };
  if (criterion.verdict === 'insufficient') return withCheck;
  if (check.status === 'met') return withCheck;
  return criterion.verdict === 'supported' ? note('partial') : note(criterion.verdict);
}
