# Requirement evidence assessment and matching agent

Implemented on `feat/strengthen-resume-match`. The application layer now separates retrieval signals from model evidence judgments. Gemini and Anthropic use the existing model adapters; no additional agent SDK or public MCP deployment is required.

## Use

```sh
# Offline: read-only retrieval signals and explicitly unassessed requirements
pnpm app
# Live drafting + one structured assessment batch at a time
APP_MODE=live MATCH_MODE=assessment pnpm app
# Live drafting + bounded supplementary search (default live matching mode)
APP_MODE=live MATCH_MODE=agent pnpm app
# Preserve the original retrieval-only comparison
APP_MODE=live MATCH_MODE=retrieval pnpm app
```

`MATCH_PROVIDER` / `MATCH_MODEL` override the existing `LLM_PROVIDER` / `LLM_MODEL` selection for matching. Credentials use the existing vendor configuration. Matching consumes private profile evidence in live mode, just as existing live drafting does. The comparison command below uses synthetic fixtures only.

Defaults: `MATCH_TOTAL_MS=90000`, `MATCH_CALL_MS=30000`, `MATCH_MAX_ROUNDS=2`, `MATCH_MAX_SEARCHES=6`. Configuration rejects out-of-range values. `MATCH_CACHE=off` disables the default bounded process-local cache. Matching has no disk evidence cache.

## Data flow and contract

1. The shared JD parser extracts the original mandatory/preferred strings.
2. `requirementsOf` assigns ids based on kind, position and text hash; explicit semicolon-separated clauses become criteria. Ambiguous conjunctions remain whole. The assessor must check all constraints within a compound criterion. This is not general semantic decomposition.
3. `match_resume({jd_text, include_evidence:true})` returns the original retrieval labels and an optional `evidenceBundle`. All existing top-level retrieval fields remain available. Its top-five candidates are reused to collect full evidence; the legacy labels still use the original top-three logic.
4. The application-layer `runMatching` batches requirements, obtains structured judgments and validates identities/quotes/completeness. The MCP tool never recursively runs the agent.
5. In agent mode a planner may issue only `search_profile` for unresolved requirement ids. Up to two rounds and six supplementary reads are allowed. Duplicate queries, unknown ids, tracker writes and recursive matching are blocked by the host. New tool evidence is consolidated into the next planning context instead of replaying growing raw histories.
6. Valid judgments survive later batch/repair/search failures. The UI displays per-requirement states, source quotes, explanations, missing information, and separate mandatory/preferred counts. Draft evidence prioritizes directly supported mandatory requirements, then partial coverage; unsupported/unassessed requirements cannot supply draft sources in assessment/agent modes.

The public reusable entry point is `src/matching/agent.ts:runMatching`. The web task API consumes it. The existing conversational CLI and `match_resume` tool remain retrieval tools rather than implicitly acquiring new model calls.

| Verdict | Meaning |
| --- | --- |
| supported | Evidence explicitly covers all constraints |
| partial | Some constraints are backed, other constraints are unresolved |
| insufficient | No adequate evidence; never proof the person lacks the ability |
| contradicted | Explicit evidence of incompatibility, not mere missing information |

Unassessed/failed/timeout/context-limited states have a null verdict, never a fabricated fallback semantic label. Duration constraints (including spelled-out English quantities) cannot become verified support through a model verdict alone; without a computed duration, supported duration judgments are capped to partial (see [Duration calculation](#duration-calculation)). Non-duration counts such as a number of delivered projects are not subject to this duration-only cap. Requirements and preferred qualifications are counted separately. No hiring probability or model-generated percentage is emitted.

## Duration calculation

Durations come from a declared `PROFILE_DIR/timeline.json`, never from the model. It is optional and not indexed for retrieval:

```json
{ "complete": false, "entries": [
  { "id": "globex-backend", "org": "Globex Corp", "role": "Backend Engineer", "start": "2022-03", "end": "present",
    "type": "full_time", "skills": ["python", "postgresql"], "domains": ["backend"] } ] }
```

- Dates are `YYYY-MM` or `YYYY`; months are counted inclusively and `present` resolves to the current month. A bare year gives a shortest and a longest span (`2022`–`2025` is 26 to 48 months) and requirements are checked against the shortest.
- Overlapping work is merged month by month (taking the higher load), part-time work is weighted by its required `fte`, and `internship` / `side_project` entries are listed but not counted as professional experience.
- `parseDurationRequirement` reads English and Chinese amounts (`3+ years`, `3-5 years`, `three years`, `三年以上`, `3-5年`, `一年半`, `6个月`) and the skills/domains they apply to (aliases such as `k8s`, `golang`, `后端`). Vague (`several years`, `多年`), conflicting or calendar-year amounts are not computed. No subject means overall professional experience; `Python or Go` counts either.
- Every duration criterion gets a host `DurationCheck` in every mode: `met` (shortest span covers it), `below`, `not_met` (only when `complete: true` and even the longest span is short) or `unknown` (no timeline, vague amount, or an untagged subject). Relevant entries are added as quotable `timeline#<id>` sources.

The model judges only whether the described work matches; the host merges that with the check:

| Model content verdict | Duration check | Result |
| --- | --- | --- |
| supported | met | supported |
| supported | below / unknown | partial, with the computed span in missing information |
| any | not_met | contradicted |
| insufficient | met / below / unknown | insufficient |
| partial / contradicted | met / below / unknown | unchanged |

`DurationCheck` is outside the model's output schema, so a model cannot supply it. The task report also compares the JD's `minYearsExperience` with overall professional months. Timeline entries are never used as resume rewrites. The cache key includes the timeline hash and the current month. Results are only as accurate as the declared dates, types and tags; a JD's duration attached to vague wording ("experience building scalable systems") is checked against overall experience while the model judges the content.

`pnpm eval:matching --split=duration` runs the 10 synthetic timeline cases (pinned in the manifest). With a content-perfect scripted assessor every case reaches its label through host logic alone; this tests the rules, not live model quality.

## Bounds, integrity and limitations

Initial evidence includes up to 40 requirements, 60 distinct complete passages and 50,000 source/heading/path characters. All original requirements remain in the report; omitted contexts are marked `context_limited`. A long passage is omitted rather than clipped. Supplemental search shares the same evidence limits. The 50,000-character allowance counts evidence, not JSON overhead or requirement/reason text. Existing retrieval labels may still be computed for additional requirements before the evidence budget is applied.

Matching runs outside the 15-second MCP tool deadline, inside a child of the task budget. When drafting is enabled, 60 seconds are reserved for subsequent drafting/verification; matching itself is capped to its configured budget and the available remainder. Supplementary reads receive cancellation signals and a bounded MCP executor. A lack of remaining phase budget yields unassessed results rather than claiming retrieval labels are semantic judgments. Remote embedding implementations may finish an already-started request after MCP cancellation.

Cache keys include the original bundle/corpus snapshot, model/provider, match protocol version, mode and search/batch limits. Source ids are validated against the actual packet, references must quote exact contiguous source text, and duplicate/unknown criteria and requirements fail validation. Cache replay reports zero incremental matching calls/tokens/searches. Incomplete execution, blocked planner calls, and provider/search failures are not cached, even when earlier judgments remain available. `meta.executionErrors` records failed or blocked execution stages; planner timeouts and search failures retain their stopping reason. This is a bounded local cache, not cross-process coordination; source changes rebuild the profile on restart as before.

Quote presence, schema compliance and a model explanation do not prove entailment. Model judgments can still mishandle negation, attribution, conflicting evidence and scope. The separate conservative draft validator remains enabled. Matching is advisory and requires source review. Requirement ids are scoped to the parsed JD; source hashes capture the evidence snapshot but do not replace a future stable corpus identity system.

Gemini uses `responseMimeType` / `responseJsonSchema`; Anthropic uses the SDK schema helper for `output_config.format`, which transforms unsupported constraints while local Zod validation enforces them. See [Gemini structured outputs](https://ai.google.dev/gemini-api/docs/structured-output) and [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs).

## Evaluation

```sh
# Offline label baseline; no .env, SDK, network or private corpus loading
pnpm eval:matching
# Explicit live calls on synthetic fixtures; cache disabled
pnpm eval:matching --live --limit=2
pnpm eval:matching --live --repeat=3 --output=/tmp/matching-comparison.json
# Choose a single mode or audit the frozen acceptance split
pnpm eval:matching --live --mode=agent --split=heldout --repeat=3
```

There are 40 author-labelled synthetic development cases and 12 frozen acceptance cases, with hashes in `evals/matching/manifest.json`. They cover direct/qualified support, cross-language wording, incomplete compound requirements, project vs production, ownership, plans, negation, numerical event confusion, and injection. They are not independently labelled population evidence. The acceptance cases are frozen for a later final audit; development tests check their hash only.

The baseline maps `supported/weak/no_evidence` retrieval labels to `supported/partial/insufficient` only for comparison. This does not turn retrieval into actual semantic assessment. Its development exact match is **16/40**, false support **16/25** non-supported gold cases, support precision **10/26**, and rejected supported gold cases **5/15**. These deliberately difficult fixtures do not estimate deployment-wide accuracy.

Reports include denominators, exact match, false support, support precision, lost supported cases (including unfinished positives), operational completion, judgment completion, errors, model calls/tokens/searches, paired agent recoveries/regressions against single-assessment mode, and p50/p95. `goldEvidenceOverlap` is only a labelled source/quote overlap proxy, not a measured general semantic citation correctness rate. A planner/search failure remains an operational error even if its initial judgment was already completed. Live comparison reuses application `MATCH_*` timing/search settings and records them with the results. Run errors/unassessed cases remain visible in task coverage; zero denominators return null. Scripted model tests establish host behavior, not live answer quality. No new real-model comparison or live improvement claim accompanies this implementation.

## Live results (2026-12-21)

First live run of the matching modes: Gemini `gemini-3.1-flash-lite`, `match-v2`, cache off, 3 repeats, default `MATCH_*` budgets (90 s total, 30 s per call, 2 rounds, 6 searches). Synthetic author-labelled fixtures only; the frozen heldout split was not run. Raw summary: [matching-live-2026-12-21.json](assets/matching-live-2026-12-21.json).

**Blocking bug found first.** Gemini rejected the assessment response schema with HTTP 400 ("too many states for serving") because of nested `maxLength`/`maxItems` bounds, so assessment and agent modes had never worked on Gemini; scripted tests could not see this. The Gemini adapter now drops size bounds from response schemas only; local zod validation still enforces them.

Dev split (40 cases x 3 = 120 runs per mode):

| Mode | Exact | False support | Support precision | False rejection | Completed | Model calls | Tokens in/out | p50 / p95 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| retrieval (label projection) | 48/120 (40%) | 48/75 (64%) | 30/78 (38%) | 15/45 (33%) | 120/120 | 0 | 0 | 1 / 1 |
| assessment | 69/120 (57%) | 0/75 (0%) | 31/31 (100%) | 14/45 (31%) | 112/120 | 121 | 66k / 14k | 883 / 30002 |
| agent | 76/120 (63%) | 0/75 (0%) | 40/40 (100%) | 5/45 (11%) | 111/120 | 170 | 95k / 16k | 948 / 30371 |

Agent vs assessment, paired by case and sample: 11 recovered, 4 regressed, at about 40% more calls and tokens.

Duration split (10 cases x 3 = 30 runs per mode):

| Mode | Exact | False support | False rejection | Completed |
| --- | --- | --- | --- | --- |
| retrieval (label projection) | 18/30 (60%) | 0/21 | 9/9 (100%) | 30/30 |
| assessment | 15/30 (50%) | 0/21 | 1/9 (11%) | 27/30 |
| agent | 16/30 (53%) | 0/21 | 1/9 (11%) | 27/30 |

What the failures show:

- **No false support in any model run.** Every `supported` verdict (71 across dev, 16 across duration) matched the label.
- **`contradicted` vs `insufficient`/`partial` is a definition disagreement, not random error.** Eight dev cases (`only_plan`, `cn_plan`, `hypothetical`, `scope_negation`, `injection`, `production_scope`, `leadership`, `education`) were judged `contradicted` in every completed run. Their profiles state an explicit negation ("No implementation has started", "The degree has not been completed"), which the assessor prompt defines as incompatibility, while the labels treat plans and missing scope as `insufficient`/`partial`. The labels or the prompt need to change; neither was changed after seeing results.
- **The model still judges length.** When the computed duration is `below` or `unknown` the model usually answers `insufficient` for the content instead of `supported`, so the host merge produces `insufficient` rather than `partial` (duration split: `below`, `overlap`, `untagged`, `side_project`, `year_only`, `vague`; dev: `year_requirement`, `cn_years`). Cases where the duration is `met` are judged correctly. The prompt instruction alone does not separate content from length.
- **Cross-language and paraphrase evidence depends on retrieval.** Assessment mode answers `insufficient` for `cn_database`, `en_paraphrase`, `cross_en_cn` and `cross_cn_en` because BM25 does not surface the passage; agent mode recovers some of them with supplementary searches.
- **About 7% of runs hit the 30 s per-call limit** (p95 is the limit itself). The cause was not traced; free-tier rate-limit waits are a likely explanation, not a confirmed one. A few agent runs are also counted as incomplete because a planner search was blocked or returned nothing, even when the judgment itself completed.

These are one model on small synthetic fixtures; they do not estimate deployment accuracy.

## Implementation validation

- All 279 tests across 28 test files pass; typecheck, build, existing claim development checks and original retrieval/JD rule evaluations pass.
- Browser smoke on isolated synthetic data and a scripted assessor displayed all four judgment types. Cancelling left the tracker at zero records; confirming a fresh preview added one. This demonstrates UI/host integration, not model accuracy.
- A drafting failure after a completed assessment preserves the matching report and explicitly marks the draft unavailable.
- No new live provider-quality comparison was run. Use the explicit live commands above for repeated measurements before evaluating the frozen acceptance split.

![Scripted synthetic matching report and confirmed tracker record](assets/resume-matching-demo.jpg)

PR review follow-up: real MCP search scores are excluded from evidence identity, failed execution cannot poison the cache, and duration verification is separate from non-duration counts. Added eight reproducing regressions; all 287 tests across 29 files, typecheck/build and offline comparisons pass. See [RESUME_MATCHING_REVIEW.md](RESUME_MATCHING_REVIEW.md).
