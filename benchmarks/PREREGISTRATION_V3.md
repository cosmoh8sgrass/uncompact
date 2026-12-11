# Benchmark v3: reworded questions. Protocol, written before any v3 run

This file, `benchmarks/wisp_forensic_queries_reworded.json` and the code that runs them are committed
before the first v3 call is made. The commit that adds them is the freeze point. v1 and v2 stay in
the report exactly as they were run.

## Why a third run

v2 found full context level with keyword retrieval into a 180K prompt (14/24 each). Its own caveat
said why that comparison was easy for retrieval: the questions use the log's own words, and the
search pulled both gold records into its 180K for 21 of the 24 positives. Someone auditing a log
they have not read does not know its vocabulary. v3 asks the same questions in other words.

v3 was designed after seeing the v1 and v2 scores, and with the hope that full context would do
better on it. That is the reason everything below is fixed in advance, the rewording was written
by a reader that never saw the log, the retriever or any score, and a stronger retrieval arm is
added on the short-context side.

## What stays the same as v2

- The 24 positives and 8 controls, their gold record IDs and expected answers.
- The scorer, `score_answers` in `uncompact/targeted_bench.py`, record-ID match within 25.
- The corpus, parser, redaction and the six 180K windows.
- `subq-savant-1.4`, `reasoning_effort="max"`, one question per call, three runs per arm, majority of three.
- Every prompt string of v2, BM25 with k1 = 1.5 and b = 0.75, two neighbours either side of a hit.
- Bad replies: at most three samples, an empty reply counts as one, none parsing means wrong.

## What changes

**The wording of the 32 questions.** `scripts/build_reworded_queries.py` holds the rule:

1. For each question, a word is banned when fewer than 5% of the log's 4,960 records contain it
   and it is not on a fixed list of grammar words. The seven template words are always allowed.
2. A reader (Claude, a fresh session) was given the 32 questions and their banned lists and nothing
   else: not the log, not the retriever, not any score. It was asked to restate each question with
   the same meaning, describing banned names by what they are.
3. The script checks every rewording: no banned word, no word of five or more letters sharing its
   first five letters with a banned one, and the closing template intact. All 32 passed.
4. The same script then measured, with no model call, how often both gold records fall inside the
   retrieved set: 21/24 with the original wording and **13/24 reworded** at 180K; 12/24 and
   **6/24** at 32K. No question was changed after that measurement.

Six of the 32 rewordings were read after the check to confirm they still ask the same thing. None
was edited. The author's instructions gave "staged / staging" as an example of the five-letter rule;
that pair does not actually share five letters, so the author may have been stricter than the rule.

**One more arm.** Retrieval with model-written search terms, the usual way to help a keyword search
when the question does not use the corpus's words:

- One call per question and run, with no log attached. The system prompt (`EXPAND_SYS` in
  `uncompact/targeted_bench_v2.py`) asks for up to 40 words or phrases likely to appear verbatim in
  the relevant records.
- The search query is the question followed by those terms. Same BM25, same neighbours, same 180K budget.
- A reply with no usable terms is resampled, three attempts in all; after that the search uses the
  question alone. Both calls count toward the arm's cost.

## Arms

| Arm | What it sees | Calls per question |
|---|---|---|
| Full context | The whole log, 1.31M tokens, in one prompt | 1 |
| Retrieval, 180K, model-written terms | Search terms from the model, then BM25 hits up to 180K | 2 |
| Retrieval, 180K | BM25 on the question alone, hits up to 180K | 1 |
| Retrieval, 32K | The same with a 32K budget | 1 |
| Chunks + merge | Each of the six 180K windows with the question in hand, then a merge | 7 |
| Rolling compaction | Notes of at most 8,000 characters carried across the six windows, written before the question is known | 1, after 6 note calls per run |

## What is measured

**Primary.** Positives answered exactly, majority of three runs, full context against retrieval with
model-written terms, on all 24 positives. Exact two-sided McNemar test.

**Secondary, all reported whatever they show.**
- The same comparison for full context against each other arm.
- The same comparisons on the 12 positives whose two ends are more than 180K tokens apart.
- Controls answered `NO_VIOLATION`, per arm.
- Per-run totals, so the spread between runs is visible.
- Calls, prompt tokens and summed latency per arm.
- For the retrieval arm with model-written terms, how often the gold records were in what it retrieved.

No correction for multiple comparisons. With 24 questions the test has little power: full context
has to win about six questions that the other arm loses, and lose none, to reach p < 0.05.

**No judged score this time.** In v2 the blind reader accepted only 14 of the 24 gold pairs, which
makes it too strict to add much. v3 reports the frozen scorer only. A reworded question is vaguer
than the original, so more answers may point at a different real occurrence and be marked wrong.
That applies to every arm and is not corrected for.

## What will not be done

- No question, gold ID, scorer rule, prompt or retrieval parameter changes after the freeze commit.
- No run is repeated because of its answer. A call is repeated only when the transport fails or
  the reply does not parse.
- No arm is dropped from the report.
- If v3 shows no difference, or shows another arm ahead of full context, that is what gets reported.
