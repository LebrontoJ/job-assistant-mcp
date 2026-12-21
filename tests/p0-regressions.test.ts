import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp, MAX_BODY_BYTES } from '../src/app/server.js';
import { quoteUnits, validateAssessment } from '../src/matching/assessor.js';
import { requirementsOf, type EvidenceBundle } from '../src/matching/types.js';
import { connectedPair } from './helpers.js';

describe('request body decoding', () => {
  let app: ReturnType<typeof createApp>;
  let pair: Awaited<ReturnType<typeof connectedPair>>;
  let port: number, token: string;
  beforeEach(async () => {
    pair = await connectedPair(); app = createApp({ client: pair.client, store: pair.store });
    app.listen(0, '127.0.0.1'); await once(app, 'listening');
    const address = app.address(); port = typeof address === 'object' && address ? address.port : 0;
    token = (await (await fetch(`http://127.0.0.1:${port}/api/config`)).json() as { token: string }).token;
  });
  afterEach(async () => { app.closeAllConnections(); await new Promise<void>(resolve => app.close(() => resolve())); await pair.client.close(); });

  /** Writes the body as separate TCP writes so the server receives the given chunks. */
  async function post(path: string, parts: Buffer[]): Promise<{ status: number; data: any }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token, 'Content-Length': parts.reduce((n, p) => n + p.length, 0) } }, res => {
        const chunks: Buffer[] = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      req.on('error', reject);
      void (async () => { for (const part of parts) { req.write(part); await sleep(20); } req.end(); })();
    });
  }

  it('keeps a CJK character intact when it is split across chunks', async () => {
    const title = '高级后端工程师';
    const bytes = Buffer.from(JSON.stringify({ jd: `${title}\n要求：\n- 熟悉 Python 与 PostgreSQL，有接口开发经验` }));
    const cut = bytes.indexOf(Buffer.from('高')) + 1; // inside the 3-byte character
    const result = await post('/api/analyse', [bytes.subarray(0, cut), bytes.subarray(cut)]);
    expect(result.status).toBe(200);
    expect(result.data.jd.title).toBe(title);
  });

  it('accepts a large CJK body up to the schema limit and rejects oversized bodies', async () => {
    // 30,000 CJK characters ≈ 90KB, previously refused with 413 before schema validation.
    const large = Buffer.from(JSON.stringify({ taskId: crypto.randomUUID(), company: '公'.repeat(30_000), role: 'x', status: 'wishlist' }));
    expect((await post('/api/preview', [large])).status).toBe(400);
    const oversized = Buffer.from(JSON.stringify({ jd: 'a'.repeat(MAX_BODY_BYTES) }));
    expect((await post('/api/analyse', [oversized])).status).toBe(413);
  });
});

describe('assessment quote integrity', () => {
  const requirement = requirementsOf({ requirements: ['Led a microservice migration'], niceToHave: [] })[0]!;
  const bundleWith = (text: string): EvidenceBundle => ({
    packets: [{ requirement, sourceIds: ['p.md#0'], retrievalStatus: 'complete' }],
    sources: [{ id: 'p.md#0', source: 'p.md', heading: 'Experience', text, hash: 'h' }], snapshotHash: '',
  });
  const output = (quote: string) => ({ items: [{ requirementId: requirement.id, criteria: [{ criterionId: requirement.criteria[0]!.id, verdict: 'supported', evidence: [{ sourceId: 'p.md#0', quote }], reason: 'quoted', missingInformation: [] }] }] });

  it('rejects a lone keyword as support', () => {
    const bundle = bundleWith('Skills: Python, Go.\nLed a microservice migration for the billing system.');
    const result = validateAssessment(output('Python'), bundle, [requirement]);
    expect(result.items[0]?.assessmentStatus).toBe('failed');
    expect(result.rejected[0]).toMatch(/too short/);
  });

  it('rejects a short Chinese fragment but accepts a clause', () => {
    const bundle = bundleWith('技能：微服务。\n主导了计费系统的微服务拆分与迁移。');
    expect(validateAssessment(output('微服务'), bundle, [requirement]).items[0]?.assessmentStatus).toBe('failed');
    expect(validateAssessment(output('主导了计费系统的微服务拆分'), bundle, [requirement]).items[0]?.verdict).toBe('supported');
  });

  it('accepts a quote whose whitespace was reflowed by the model', () => {
    const bundle = bundleWith('Led a microservice\n  migration for the billing system.');
    const result = validateAssessment(output('Led a microservice migration for the billing system.'), bundle, [requirement]);
    expect(result.items[0]?.verdict).toBe('supported');
  });

  it('counts clause units across scripts', () => {
    expect(quoteUnits('Python')).toBe(1);
    expect(quoteUnits('Built Python services.')).toBe(3);
    expect(quoteUnits('从未做过 Spark 集群运维。')).toBe(5);
  });
});
