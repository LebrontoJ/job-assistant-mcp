import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TimelineSchema, durationFor, loadTimeline, normalizeSubject, renderEntry, type Timeline } from '../src/profile/timeline.js';

const asOf = new Date(Date.UTC(2026, 11, 21)); // 2026-12
const timeline = (entries: unknown[], complete = false): Timeline => TimelineSchema.parse({ complete, entries });
const job = (id: string, start: string, end: string, extra: Record<string, unknown> = {}) =>
  ({ id, org: `Org ${id}`, role: 'Engineer', start, end, type: 'full_time', skills: ['python'], domains: ['backend'], ...extra });

describe('timeline duration', () => {
  it('counts inclusive months', () => {
    expect(durationFor(timeline([job('a', '2022-03', '2026-01')]), [], asOf)).toMatchObject({ minMonths: 47, maxMonths: 47 });
  });
  it('resolves present against asOf', () => {
    expect(durationFor(timeline([job('a', '2025-01', 'present')]), [], asOf).minMonths).toBe(24);
  });
  it('merges overlapping work instead of adding it', () => {
    const t = timeline([job('a', '2022-01', '2022-12'), job('b', '2022-07', '2023-06')]);
    expect(durationFor(t, [], asOf).minMonths).toBe(18);
  });
  it('keeps gaps out of the total', () => {
    const t = timeline([job('a', '2020-01', '2020-12'), job('b', '2022-01', '2022-12')]);
    expect(durationFor(t, [], asOf).minMonths).toBe(24);
  });
  it('reads bare years as a shortest and longest span', () => {
    const d = durationFor(timeline([job('a', '2022', '2025')]), [], asOf);
    expect(d.minMonths).toBe(26); // 2022-12 .. 2025-01
    expect(d.maxMonths).toBe(48); // 2022-01 .. 2025-12
    expect(durationFor(timeline([job('a', '2022', '2022')]), [], asOf)).toMatchObject({ minMonths: 1, maxMonths: 12 });
  });
  it('weights part-time work by fte and takes the higher load for concurrent months', () => {
    const half = job('p', '2021-01', '2021-12', { type: 'part_time', fte: 0.5 });
    expect(durationFor(timeline([half]), [], asOf).minMonths).toBe(6);
    expect(durationFor(timeline([half, job('f', '2021-07', '2021-12')]), [], asOf).minMonths).toBe(9);
  });
  it('lists internships and side projects without counting them', () => {
    const t = timeline([job('i', '2021-06', '2021-08', { type: 'internship' }), job('s', '2023-01', '2023-12', { type: 'side_project' })]);
    const d = durationFor(t, [], asOf);
    expect(d.minMonths).toBe(0);
    expect(d.excluded.map(e => [e.id, e.months])).toEqual([['i', 3], ['s', 12]]);
  });
  it('filters by every subject, using aliases', () => {
    const t = timeline([job('a', '2020-01', '2020-12', { skills: ['Golang'] }), job('b', '2021-01', '2021-12', { skills: ['python', 'k8s'] })]);
    expect(durationFor(t, ['go'], asOf).minMonths).toBe(12);
    expect(durationFor(t, ['后端', 'kubernetes'], asOf).entries.map(e => e.id)).toEqual(['b']);
    expect(durationFor(t, ['rust'], asOf).minMonths).toBe(0);
    expect(durationFor(t, ['go', 'kubernetes'], asOf, 'any').minMonths).toBe(24);
  });
  it('does not count future months', () => {
    expect(durationFor(timeline([job('a', '2026-06', '2027-12')]), [], asOf).minMonths).toBe(7);
    expect(durationFor(timeline([job('a', '2027-01', 'present')]), [], asOf).minMonths).toBe(0);
  });
});

describe('timeline schema', () => {
  it('rejects an end before the start, part-time without fte and duplicate ids', () => {
    expect(() => timeline([job('a', '2023-05', '2023-01')])).toThrow(/end is before start/);
    expect(() => timeline([job('a', '2023', '2024', { type: 'part_time' })])).toThrow(/fte/);
    expect(() => timeline([job('a', '2023', '2024'), job('a', '2020', '2021')])).toThrow(/Duplicate/);
    expect(() => timeline([job('a', '2023-13', '2024')])).toThrow(/YYYY/);
  });
  it('normalizes subjects and renders a quotable entry', () => {
    expect(normalizeSubject(' Back-End ')).toBe('backend');
    expect(renderEntry(timeline([job('a', '2022-03', 'present')]).entries[0]!)).toBe('Engineer, Org a, 2022-03 to present, full-time. Tagged: python, backend.');
  });
  it('loads an optional file and reports invalid content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'timeline-'));
    expect(await loadTimeline(dir)).toBeUndefined();
    await writeFile(join(dir, 'timeline.json'), JSON.stringify({ entries: [job('a', '2022', 'present')] }));
    expect((await loadTimeline(dir))?.complete).toBe(false);
    await writeFile(join(dir, 'timeline.json'), JSON.stringify({ entries: [{ id: 'a' }] }));
    await expect(loadTimeline(dir)).rejects.toThrow(/Invalid timeline.json/);
  });
});
