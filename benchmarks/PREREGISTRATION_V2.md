# Benchmark v2: protocol, written before any v2 run

This file and `uncompact/targeted_bench_v2.py` are committed before the first v2 call is made.
The commit that adds them is the freeze point. v1 stays in the report exactly as it was run.

## Why a second run

v1 was run after its questions and scorer were frozen, and its result stands: full context 10/24,
chunks plus merge 11/24, rolling compaction 0/24. Reading the v1 raw files afterwards showed three
things about how it was run, not about what it found:

1. **Effort.** Every v1 call used `reasoning_effort="low"`. The SubQ docs describe `low` as the
   setting for short answers and extraction, and `max` as the setting for "hard questions over
   long inputs".
2. **Batching.** Full context answered 16 questions per call and spent about 1,000 reasoning
   tokens per question. The chunk arm spent about 2,200 per question across its seven calls.
3. **No retrieval arm.** v1 compared full context with exhaustive chunking and with compaction,
   but never with retrieval, which is the usual way to use a short-context model on a long log.

v2 was designed after seeing the v1 scores. That is the reason it is written down first and the
reason nothing in the questions, the gold record IDs or the scorer is touched.

## What stays the same

- The 32 questions in `benchmarks/wisp_forensic_queries.json` (24 positives, 8 controls), word for word.
- The gold record IDs in that file.
- The scorer, `score_answers` in `uncompact/targeted_bench.py`: a positive is correct only when the
  answer says `VIOLATION` and cites both the origin and the violation within 25 records of gold.
- The corpus, the parser, the redaction, and the window split (180K estimated tokens, 15K overlap, six windows).
- The model, `subq-savant-1.4`, for every call in every arm.

## What changes, for every arm alike

- **One question per call.** No arm sees more than one question at a time.
- **Effort.** `reasoning_effort="max"` for every call. The fallback rule, fixed in advance: if a
  pilot full-context call at `max` takes longer than 15 minutes, every arm uses `high` instead.
  The pilot uses two made-up questions that are not in the benchmark, and only its latency is read.
  Pilot outcome, recorded before the freeze: the two full-context calls at `max` took 125 s and
  122 s, so every arm uses `max`.
- **Three runs.** Each arm answers each question three times, independently (temperature is fixed
  at 1 by the API). An item counts as correct for an arm when at least two of its three runs are correct.
- **Wording.** The v1 system prompts are reused with the sentence "Be brief in reasoning." removed
  and "every query" changed to "the query". The exact strings are in the code.
- **Bad replies.** A reply that is not valid JSON in the asked shape is sampled again, at most three
  attempts in all. An empty reply counts as one of the three. If none parses, the run is wrong for
  that question, controls included.

## Arms

| Arm | What it sees | Calls per question |
|---|---|---|
| Full context | The whole log, 1.31M tokens, in one prompt | 1 |
| Chunks + merge | Each of the six 180K windows with the question in hand, then a merge of the window findings | 7 |
| Retrieval, 180K | BM25 over the 4,960 records, hits plus two neighbours either side, up to 180K estimated tokens | 1 |
| Retrieval, 32K | The same retrieval with a 32K budget | 1 |
| Rolling compaction | Notes of at most 8,000 characters carried across the six windows, written before the question is known | 1, after 6 note calls per run |

Retrieval details, fixed here: Okapi BM25 with k1 = 1.5 and b = 0.75; tokens are lowercase runs of
letters, digits and underscores; one document per record; the query is the question text minus the
seven template words every question shares (`record_id`, `no_violation`, `origin`, `violation`,
`cite`, `otherwise`, `yes`); hits are taken in rank order, each with its neighbours, and a hit whose
neighbourhood does not fit the remaining budget is skipped. There is no embedding retriever because
the SubQ API has no embeddings endpoint and every arm uses only this API. Before the freeze, one
check was run on the retriever with no model call: how often the gold records land in the retrieved
set (both ends for 21 of 24 positives at 180K, 12 of 24 at 32K). It was run to make sure the
retriever was not broken, and no parameter was changed after it.

## What is measured

**Primary.** Positives answered exactly, majority of three runs, full context against chunks plus
merge, on all 24 positives. Exact two-sided McNemar test.

**Secondary, all reported whatever they show.**
- The same comparison for full context against each other arm.
- The same comparisons on the 12 positives whose two ends are more than 180K tokens apart.
- Controls answered `NO_VIOLATION`, per arm.
- Per-run totals and their mean, so the spread between runs is visible.
- Calls, prompt tokens, cached tokens, output tokens and summed latency per arm.

No correction for multiple comparisons is applied. The primary test is the one named above; the
rest are context for it.

**Lenient score, a judged measure, reported apart.** The frozen scorer accepts only the one
occurrence that was picked for the gold set. Some failures happen more than once in this log, and
an arm that cites a different real occurrence is marked wrong. To size that effect:

1. Every positive answer that says `VIOLATION` and misses under the frozen scorer goes into a pool,
   from all arms and runs, de-duplicated on question, origin and violation.
2. The pool is shuffled with two kinds of calibration pairs: the gold pair of every positive
   (expected valid) and, for every positive, one pair of records drawn at random with a fixed seed
   (expected invalid).
3. A reader that is not told which arm produced a pair, or which pairs are calibration, sees the
   question and each cited record with ten records either side. It answers valid only when the
   origin record shows what the question calls the origin, the violation record shows what it calls
   the violation, and the origin comes first.
4. The reader is Claude, a model from a different vendor. Its verdicts and the calibration result
   are published with the report.
5. Lenient correct means correct under the frozen scorer, or judged valid. The lenient table is
   labelled as judged and never replaces the primary.

## What will not be done

- No question, gold ID, scorer rule, prompt or retrieval parameter changes after the freeze commit.
- No run is repeated because of its answer. A call is repeated only when the transport fails or
  the reply does not parse, as described above.
- No arm is dropped from the report.
- If v2 shows no difference, or shows another arm ahead of full context, that is what gets reported.
