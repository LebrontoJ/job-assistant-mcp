import { describe, expect, it } from 'vitest';
import { applyDuration, checkDuration, formatMonths } from '../src/matching/duration-check.js';
import { runMatching } from '../src/matching/agent.js';
import { MatchCache } from '../src/matching/cache.js';
import { collectEvidence } from '../src/matching/evidence.js';
import { validateAssessment } from '../src/matching/assessor.js';
import { requirementsOf, type AssessedCriterion, type DurationCheck, type EvidenceBundle } from '../src/matching/types.js';
import { TimelineSchema, type Timeline } from '../src/profile/timeline.js';
import type { ChatRequest, LLMClient } from '../src/agent/llm/types.js';

const asOf = new Date(Date.UTC(2026, 11, 1));
const timeline = (complete = false): Timeline => TimelineSchema.parse({ complete, entries: [
  { id: 'globex', org: 'Globex', role: 'Backend Engineer', start: '2022-03', end: '2026-01', type: 'full_time', skills: ['python', 'postgresql'], domains: ['backend'] },
  { id: 'initech', org: 'Initech', role: 'Frontend Developer', start: '2020-01', end: '2021-06', type: 'full_time', skills: ['react'], domains: ['frontend'] },
  { id: 'alerts', org: 'Personal', role: 'Maintainer', start: '2023-01', end: '2023-12', type: 'side_project', skills: ['go'], domains: ['backend'] },
] });

describe('checkDuration', () => {
  it('meets a requirement covered by the shortest span', () => {
    expect(checkDuration('3+ years of backend experience', timeline(), asOf)).toMatchObject({ status: 'met', minMonths: 47, requiredMonths: 36, subjects: ['backend'] });
    expect(checkDuration('五年以上工作经验', timeline(), asOf)).toMatchObject({ status: 'met', minMonths: 65, subjects: [] });
  });
  it('reports below unless a complete timeline rules it out', () => {
    expect(checkDuration('5 years of Python', timeline(), asOf)?.status).toBe('below');
    expect(checkDuration('5 years of Python', timeline(true), asOf)).toMatchObject({ status: 'not_met', reason: expect.stringContaining('3y 11m of python') });
  });
  it('does not count side projects', () => {
    const check = checkDuration('1 year of Go', timeline(true), asOf)!;
    expect(check).toMatchObject({ status: 'not_met', minMonths: 0 });
    expect(check.excluded.map(e => e.id)).toEqual(['alerts']);
  });
  it('stays unknown without a timeline, an exact amount or a tagged subject', () => {
    expect(checkDuration('3 years of backend', undefined, asOf)?.status).toBe('unknown');
    expect(checkDuration('several years of backend', timeline(true), asOf)?.status).toBe('unknown');
    expect(checkDuration('3 years of Rust', timeline(true), asOf)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('rust') });
    expect(checkDuration('Built Python services', timeline(), asOf)).toBeUndefined();
  });
  it('uses tagged subjects only for "or" requirements', () => {
    expect(checkDuration('3 years of Python or Rust', timeline(true), asOf)).toMatchObject({ status: 'met', subjects: ['python'] });
  });
  it('formats months', () => {
    expect([formatMonths(0), formatMonths(8), formatMonths(24), formatMonths(47)]).toEqual(['0m', '8m', '2y', '3y 11m']);
  });
});

describe('applyDuration', () => {
  const criterion = (verdict: AssessedCriterion['verdict']): AssessedCriterion => ({ criterionId: 'c', verdict, evidence: [], reason: 'Model reason.', missingInformation: verdict === 'supported' ? [] : ['more'] });
  const check = (status: DurationCheck['status']): DurationCheck => ({ status, requiredMonths: 36, subjects: [], match: 'all', entries: [], excluded: [], reason: `status ${status}` });
  it.each([
    ['supported', 'met', 'supported'], ['supported', 'unknown', 'partial'], ['supported', 'below', 'partial'],
    ['partial', 'met', 'partial'], ['partial', 'below', 'partial'], ['insufficient', 'met', 'insufficient'],
    ['insufficient', 'below', 'insufficient'], ['supported', 'not_met', 'contradicted'], ['insufficient', 'not_met', 'contradicted'],
    ['contradicted', 'met', 'contradicted'],
  ] as const)('%s content + %s duration -> %s', (model, status, expected) => {
    const out = applyDuration(criterion(model), check(status));
    expect(out.verdict).toBe(expected);
    expect(out.duration?.status).toBe(status);
  });
  it('explains a downgrade in missing information', () => {
    expect(applyDuration(criterion('supported'), check('below')).missingInformation).toEqual(['status below']);
  });
});

describe('assessment integration', () => {
  const requirement = requirementsOf({ requirements: ['3+ years of backend experience'], niceToHave: [] })[0]!;
  const bundle: EvidenceBundle = { packets: [{ requirement, sourceIds: ['p.md#0'], retrievalStatus: 'complete' }],
    sources: [{ id: 'p.md#0', source: 'p.md', heading: 'Experience', text: 'Built backend services in Python at Globex.', hash: 'h' }], snapshotHash: '' };
  const output = (extra: Record<string, unknown> = {}) => ({ items: [{ requirementId: requirement.id, criteria: [{ criterionId: requirement.criteria[0]!.id, verdict: 'supported',
    evidence: [{ sourceId: 'p.md#0', quote: 'Built backend services in Python' }], reason: 'Backend work is described.', missingInformation: [], ...extra }] }] });

  it('keeps the old cap when no checks are supplied', () => {
    expect(validateAssessment(output(), bundle, [requirement]).items[0]?.verdict).toBe('partial');
  });
  it('rejects a model that tries to supply its own duration result', () => {
    expect(() => validateAssessment(output({ duration: { status: 'met' } }), bundle, [requirement])).toThrow();
  });

  const scripted = (seen: unknown[] = []): LLMClient => ({ provider: 'scripted', model: 'duration', chat: async (req: ChatRequest) => {
    const input = JSON.parse((req.messages[0] as { text: string }).text);
    seen.push(input);
    const source = input.sources.find((s: any) => s.source === 'experience.md');
    return { text: JSON.stringify({ items: input.requirements.map((r: any) => ({ requirementId: r.id, criteria: r.criteria.map((c: any) => ({ criterionId: c.id, verdict: 'supported',
      evidence: [{ sourceId: source.id, quote: 'Built backend services in Python' }], reason: 'Backend work is described.', missingInformation: [] })) })) }), toolCalls: [], finish: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
  } });
  const initial = () => collectEvidence({ requirements: ['3+ years of backend experience'], niceToHave: [] },
    async () => [{ id: 'experience.md#0', source: 'experience.md', heading: 'Experience', text: 'Built backend services in Python at Globex.' }]);

  it('turns a supported content judgment into verified support when the timeline covers the duration', async () => {
    const seen: any[] = [];
    const result = await runMatching(await initial(), { mode: 'assessment', llm: scripted(seen), timeline: timeline(), asOf });
    expect(result.items[0]).toMatchObject({ verdict: 'supported', assessmentStatus: 'assessed' });
    expect(result.items[0]?.criteria[0]?.duration).toMatchObject({ status: 'met', minMonths: 47 });
    expect(result.sources.map(s => s.id)).toContain('timeline#globex');
    expect(result.timeline).toMatchObject({ asOf: '2026-12', complete: false, entries: 3 });
    expect(seen[0].computedDurations[0]).toMatchObject({ status: 'met' });
  });
  it('reports duration checks in retrieval mode too', async () => {
    const result = await runMatching(await initial(), { mode: 'retrieval', timeline: timeline(), asOf });
    expect(Object.values(result.durations)[0]).toMatchObject({ status: 'met' });
    expect(result.items[0]?.verdict).toBeNull();
  });
  it('keys the cache on the timeline and month', async () => {
    const cache = new MatchCache(); let calls = 0;
    const llm = scripted(); const counted: LLMClient = { ...llm, chat: async req => { calls++; return llm.chat(req); } };
    const bundle = await initial();
    await runMatching(bundle, { mode: 'assessment', llm: counted, cache, timeline: timeline(), asOf });
    expect((await runMatching(bundle, { mode: 'assessment', llm: counted, cache, timeline: timeline(), asOf })).meta.cacheHit).toBe(true);
    await runMatching(bundle, { mode: 'assessment', llm: counted, cache, timeline: timeline(true), asOf });
    await runMatching(bundle, { mode: 'assessment', llm: counted, cache, timeline: timeline(), asOf: new Date(Date.UTC(2027, 0, 1)) });
    expect(calls).toBe(3);
  });
});
