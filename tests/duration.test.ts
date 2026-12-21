import { describe, expect, it } from 'vitest';
import { findSubjects, parseDurationRequirement } from '../src/matching/duration.js';
import { isQuantitative } from '../src/server/match.js';

const months = (t: string) => parseDurationRequirement(t)?.minMonths;

describe('duration requirement parsing', () => {
  it('reads English amounts', () => {
    expect(months('5+ years of backend experience')).toBe(60);
    expect(months('At least 3 years of Python')).toBe(36);
    expect(months('three years of cloud experience')).toBe(36);
    expect(months('3-5 years building APIs')).toBe(36);
    expect(months('1.5 years with Kubernetes')).toBe(18);
    expect(months('6 months of production support')).toBe(6);
    expect(months('half a year of on-call')).toBe(6);
    expect(months('a year of Go experience')).toBe(12);
  });
  it('reads Chinese amounts', () => {
    expect(months('三年以上 Python 开发经验')).toBe(36);
    expect(months('需要3年以上工作经验')).toBe(36);
    expect(months('3-5年后端经验')).toBe(36);
    expect(months('十年以上软件开发经验')).toBe(120);
    expect(months('6个月以上实习')).toBe(6);
    expect(months('一年半云计算经验')).toBe(18);
    expect(months('半年以上运维经验')).toBe(6);
  });
  it('leaves vague, conflicting or calendar amounts uncomputed', () => {
    expect(months('several years of backend work')).toBeNull();
    expect(months('多年后端开发经验')).toBeNull();
    expect(months('3 years overall and 2 years of Go')).toBeNull();
    expect(months('2023 至 2025 年参与项目')).toBeNull();
  });
  it('returns null for text without a duration', () => {
    expect(parseDurationRequirement('Strong knowledge of PostgreSQL')).toBeNull();
    expect(parseDurationRequirement('Experience with Python 3')).toBeNull();
  });
});

describe('duration subjects', () => {
  it('finds skills and domains, normalized', () => {
    expect(parseDurationRequirement('3+ years of backend experience with Python')?.subjects.sort()).toEqual(['backend', 'python']);
    expect(parseDurationRequirement('三年以上后端开发经验')?.subjects).toEqual(['backend']);
    expect(parseDurationRequirement('2 years with k8s')?.subjects).toEqual(['kubernetes']);
    expect(parseDurationRequirement('5 years of professional software experience')?.subjects).toEqual([]);
  });
  it('does not read ordinary words as short skills', () => {
    expect(findSubjects('willing to go the extra mile for the rest of the team')).toEqual([]);
    expect(findSubjects('2 years of Go and REST APIs').sort()).toEqual(['go', 'rest']);
    expect(findSubjects('JavaScript experience')).toEqual(['javascript']);
  });
  it('uses timeline tags as extra vocabulary', () => {
    expect(findSubjects('3 years of payments engineering', ['payments'])).toEqual(['payments']);
  });
  it('treats "or" as any subject', () => {
    expect(parseDurationRequirement('3 years of Python or Go')).toMatchObject({ match: 'any' });
    expect(parseDurationRequirement('3 years of Python and Go')).toMatchObject({ match: 'all' });
  });
});

describe('retrieval quantity detection keeps its contract', () => {
  it('still flags durations and counts', () => {
    for (const t of ['5+ years of backend experience', 'at least 3 languages', '10+ engineers', '至少三年后端经验', 'several years of Python']) expect(isQuantitative(t), t).toBe(true);
    for (const t of ['Strong knowledge of PostgreSQL', 'Experience with Python 3', 'Led an incident']) expect(isQuantitative(t), t).toBe(false);
  });
});
