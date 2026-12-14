from __future__ import annotations

import json
import shutil
import urllib.request
from pathlib import Path
from typing import Optional

import typer
from rich.console import Console
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from uncompact.auditor import run_full_audit
from uncompact.benchmark import run_three_arm_benchmark
from uncompact.fleet import run_fleet_audit
from uncompact.hooks import DEFAULT_HOOK_COMMAND, install_claude_hook, run_claude_compact_hook
from uncompact.models import AuditReport, GoldItem
from uncompact.parsers import format_records_for_prompt, parse_agent_logs, parse_claude_code_logs
from uncompact.recover import recover_from_audit_report, run_live_recovery
from uncompact.sft_audit import build_sft_corpus_blob, fetch_swe_smith_resolved, run_sft_reward_hack_audit
from uncompact.subq_client import SubQClient, extract_json_payload

app = typer.Typer(
    name="uncompact",
    help="Uncompact — Agent Flight Recorder & Compaction Autopsy built with SubQ Savant 1.4 & SubQ Snap 1.3.",
    no_args_is_help=True,
)
console = Console()


def _progress(msg: str) -> None:
    console.print(f"[cyan]▸[/cyan] {msg}")
    import sys
    sys.stdout.flush()


@app.command("fetch")
def fetch_public_wisp(
    dest: Path = typer.Option(Path("data/wisp_full"), help="Destination directory for MIT Wisp Claude Code logs."),
) -> None:
    """Reproducibly download the MIT-licensed Wisp Claude Code workstation logs from Hugging Face."""
    api_url = (
        "https://huggingface.co/api/datasets/crispwisp/wisp-claude-code-sessions"
        "/tree/main/transcripts/-home-me?recursive=true"
    )
    _progress("Listing MIT-licensed crispwisp/wisp-claude-code-sessions transcripts...")
    items = json.loads(urllib.request.urlopen(api_url, timeout=30).read().decode("utf-8"))
    jsonls = [x for x in items if x.get("path", "").endswith(".jsonl")]
    base = "https://huggingface.co/datasets/crispwisp/wisp-claude-code-sessions/resolve/main/"
    dest.mkdir(parents=True, exist_ok=True)
    downloaded = 0
    for x in jsonls:
        rel = x["path"][len("transcripts/-home-me/") :]
        out = dest / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        if not out.is_file():
            urllib.request.urlretrieve(base + x["path"], out)
            downloaded += 1
    console.print(f"[green]✓[/green] Ready: {len(jsonls)} JSONL files in [bold]{dest}[/bold] ({downloaded} newly downloaded).")


@app.command("redact-preview")
def redact_preview(
    path: Path = typer.Argument(..., help="Claude Code or Codex CLI JSONL file or project directory."),
    fmt: str = typer.Option("auto", "--format", help="Log format: auto | claude | codex."),
    include_subagents: bool = typer.Option(True, help="Include subagent transcripts (Claude Code)."),
    no_redact: bool = typer.Option(False, help="Disable local PII/secret redactor (not recommended)."),
) -> None:
    """Dry-run parser & local redactor: inspect exact tokens, compaction boundaries, and redactions BEFORE calling any API."""
    corpus, detected_fmt = parse_agent_logs(
        [path],
        fmt=fmt,  # type: ignore[arg-type]
        corpus_name=path.name,
        redact=not no_redact,
        include_subagents=include_subagents,
    )
    tbl = Table(title="Uncompact Dry-Run & Redaction Preview", show_header=True)
    tbl.add_column("Metric", style="bold")
    tbl.add_column("Value")
    tbl.add_row("Detected format", detected_fmt)
    tbl.add_row("Files parsed", str(corpus.files_parsed))
    tbl.add_row("Unique sessions", str(len(corpus.session_ids)))
    tbl.add_row("Deduplicated records", f"{corpus.total_records:,}")
    tbl.add_row("Estimated tokens", f"{corpus.est_tokens:,} / 4,000,000 ({corpus.est_tokens / 40_000:.1f}% of Savant window)")
    tbl.add_row("Compaction boundaries", str(len(corpus.compactions)))
    tbl.add_row("Images stripped (placeholders)", str(corpus.image_placeholders_stripped))
    tbl.add_row("Redactor enabled", str(corpus.redaction.enabled))
    tbl.add_row("Total secrets/PII scrubbed", str(corpus.redaction.total_replacements))
    for k, v in corpus.redaction.by_category.items():
        tbl.add_row(f"  ↳ {k}", str(v))
    console.print(tbl)

    if corpus.compactions:
        ctbl = Table(title="Detected Compaction Boundaries")
        ctbl.add_column("ID")
        ctbl.add_column("Record")
        ctbl.add_column("Trigger")
        ctbl.add_column("Pre-Tokens")
        ctbl.add_column("Cumulative Tok")
        ctbl.add_column("Summary Tok")
        for c in corpus.compactions:
            ctbl.add_row(
                c.boundary_id,
                c.record_id,
                c.trigger,
                f"{c.pre_tokens:,}" if c.pre_tokens else "—",
                f"{c.cumulative_tokens:,}",
                f"{c.summary_est_tokens:,}",
            )
        console.print(ctbl)


@app.command("audit")
def audit_cmd(
    path: Path = typer.Argument(..., help="Claude Code or Codex CLI JSONL file or directory."),
    fmt: str = typer.Option("auto", "--format", help="Log format: auto | claude | codex."),
    out: Path = typer.Option(Path("data/runs/audit_report.json"), help="Output AuditReport JSON path."),
    raw_dir: Path = typer.Option(Path("data/runs/raw"), help="Directory to persist raw streaming Savant responses."),
    name: str = typer.Option("Wisp Claude Code Workstation (-home-me)", help="Display name for the corpus."),
    reasoning: str = typer.Option("low", help="Savant reasoning effort: low | high | max."),
    seed: Optional[int] = typer.Option(None, help="Optional sampling seed (omit for fastest default sampling)."),
    include_subagents: bool = typer.Option(True, help="Include subagent transcripts."),
    no_snap: bool = typer.Option(False, help="Skip SubQ Snap verification & compaction heatmap."),
    dry_run: bool = typer.Option(False, help="Only parse, redact, and print token/cost preview without calling API."),
) -> None:
    """Run full-context SubQ Savant 1.4 audit + SubQ Snap 1.3 verification & Compaction Loss Heatmap."""
    corpus, detected_fmt = parse_agent_logs(
        [path],
        fmt=fmt,  # type: ignore[arg-type]
        corpus_name=name,
        source_description=f"Parsed ({detected_fmt if fmt != 'auto' else 'auto'}) from {path}",
        license_attribution="MIT License (crispwisp/wisp-claude-code-sessions) or user-supplied local logs",
        redact=True,
        include_subagents=include_subagents,
    )
    console.print(
        Panel(
            f"[bold]{corpus.name}[/bold] (format={detected_fmt})\n"
            f"Records: {corpus.total_records:,} | Est. tokens: {corpus.est_tokens:,} | "
            f"Compactions: {len(corpus.compactions)} | Scrubbed PII/secrets: {corpus.redaction.total_replacements}",
            title="Uncompact Flight Recorder",
        )
    )
    if dry_run:
        console.print("[yellow]Dry run complete — no API calls made.[/yellow]")
        return

    client = SubQClient()
    report = run_full_audit(
        corpus,
        client,
        reasoning_effort=reasoning,
        seed=seed,
        save_raw_dir=raw_dir,
        run_snap=not no_snap,
        on_progress=_progress,
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(report.model_dump_json(indent=2), encoding="utf-8")
    console.print(
        f"[green]✓[/green] Saved audit report to [bold]{out}[/bold] — "
        f"Savant prompt_tokens={report.savant_prompt_tokens:,}, "
        f"grounded={report.grounded_findings_count}/{report.total_proposed_findings}, "
        f"snap_verified={report.snap_verified_findings_count}, "
        f"heatmap_facts={len(report.compaction_loss_matrix)}"
    )


@app.command("bench-v2")
def bench_v2_cmd(
    path: Path = typer.Argument(Path("data/wisp_full"), help="Claude Code JSONL file or directory."),
    out: Path = typer.Option(Path("data/runs/benchmark_v2_report.json"), help="Output report JSON."),
    raw_dir: Path = typer.Option(Path("data/runs/targeted_bench_v2_raw"), help="Directory for raw responses."),
    arms: Optional[str] = typer.Option(None, help="Comma-separated arm ids to run. Default: all."),
    questions: Optional[str] = typer.Option(None, help="Comma-separated question ids. Default: all 32."),
    replicates: int = typer.Option(3, help="Independent runs per arm and question."),
) -> None:
    """Rerun the frozen 32 questions one per call, with a retrieval arm (benchmarks/PREREGISTRATION_V2.md)."""
    from uncompact.targeted_bench_v2 import V2_ARMS, run_benchmark_v2

    rep = run_benchmark_v2(
        corpus_dir=path,
        raw_dir=raw_dir,
        out_path=out,
        arms=tuple(arms.split(",")) if arms else V2_ARMS,
        only_questions=tuple(questions.split(",")) if questions else None,
        replicates=replicates,
        on_progress=_progress,
    )
    _print_rerun_table(rep, "Benchmark v2", out)


@app.command("bench-v3")
def bench_v3_cmd(
    path: Path = typer.Argument(Path("data/wisp_full"), help="Claude Code JSONL file or directory."),
    out: Path = typer.Option(Path("data/runs/benchmark_v3_report.json"), help="Output report JSON."),
    raw_dir: Path = typer.Option(Path("data/runs/targeted_bench_v3_raw"), help="Directory for raw responses."),
    arms: Optional[str] = typer.Option(None, help="Comma-separated arm ids to run. Default: all six."),
    replicates: int = typer.Option(3, help="Independent runs per arm and question."),
) -> None:
    """The same 32 questions reworded so a keyword search cannot look them up (benchmarks/PREREGISTRATION_V3.md)."""
    from uncompact.targeted_bench_v2 import V3_ARMS, run_benchmark_v2

    rep = run_benchmark_v2(
        corpus_dir=path,
        queries_path=Path("benchmarks/wisp_forensic_queries_reworded.json"),
        raw_dir=raw_dir,
        out_path=out,
        arms=tuple(arms.split(",")) if arms else V3_ARMS,
        protocol="benchmarks/PREREGISTRATION_V3.md",
        primary_test="arm_a_vs_arm_x180_all_positives",
        replicates=replicates,
        on_progress=_progress,
    )
    _print_rerun_table(rep, "Benchmark v3, reworded questions", out)


def _print_rerun_table(rep: dict, title: str, out: Path) -> None:
    tbl = Table(title=f"{title} · effort={rep['reasoning_effort']} · {rep['replicates']} runs, majority vote")
    for col in ("Arm", "Calls", "Exact / positives", "Same window", "Across windows", "Controls", "Per run"):
        tbl.add_column(col)
    for a in rep["arms"]:
        tbl.add_row(
            a["arm_name"],
            str(a["num_api_calls"]),
            f"{a['positives']['majority_correct']}/{a['positives']['total']}",
            f"{a['in_window']['majority_correct']}/{a['in_window']['total']}",
            f"{a['cross_window']['majority_correct']}/{a['cross_window']['total']}",
            f"{a['negatives']['majority_correct']}/{a['negatives']['total']}",
            ", ".join(str(x) for x in a["positives"]["per_replicate"]),
        )
    console.print(tbl)
    for name, t in rep["statistical_tests"].items():
        console.print(f"  {name}: p={t['p']:.4f} (full only {t['a_only']}, other only {t['other_only']})")
    console.print(f"[green]Saved[/green] {out}")


@app.command("bench")
def bench_cmd(
    path: Path = typer.Argument(Path("data/wisp_full"), help="Claude Code JSONL file or directory."),
    mode: str = typer.Option("targeted", help="Benchmark mode: targeted (pre-registered 32-query) | open (unprompted)."),
    queries: Path = typer.Option(Path("benchmarks/wisp_forensic_queries.json"), help="Frozen 32-query forensic benchmark JSON."),
    gold: Path = typer.Option(Path("benchmarks/wisp_gold.json"), help="Frozen 24-item verified gold JSON (for --mode open)."),
    out: Path = typer.Option(Path("data/runs/benchmark_report.json"), help="Output BenchmarkReport JSON."),
    raw_dir: Path = typer.Option(Path("data/runs/targeted_bench_raw"), help="Directory for raw arm responses."),
    reuse_arm_a: Optional[Path] = typer.Option(None, help="Optional saved raw Savant full audit JSON to reuse for Arm A (--mode open)."),
    window_tokens: int = typer.Option(180_000, help="Window size for Arms B and C (--mode open)."),
    overlap_tokens: int = typer.Option(15_000, help="Overlap size for Arms B and C (--mode open)."),
    seed: Optional[int] = typer.Option(None, help="Optional sampling seed (--mode open)."),
    include_subagents: bool = typer.Option(True, help="Include subagent transcripts."),
) -> None:
    """Run the Pre-Registered 3-Arm Experiment (Arm A Full 1.31M vs Arm B 180K Chunk+Merge vs Arm C 180K Blind Rolling)."""
    if mode == "targeted":
        from uncompact.targeted_bench import run_targeted_3arm_benchmark

        rep = run_targeted_3arm_benchmark(
            corpus_dir=path,
            queries_path=queries,
            raw_dir=raw_dir,
            out_path=out,
            on_progress=_progress,
        )
        tbl = Table(title="Pre-Registered 32-Query 3-Arm Benchmark (Zero LLM Judge)")
        tbl.add_column("Arm")
        tbl.add_column("Calls")
        tbl.add_column("Prompt Tok")
        tbl.add_column("Latency")
        tbl.add_column("In-Win (<180K)")
        tbl.add_column("Cross-Win (>=180K)")
        tbl.add_column("Neg. Spec.")
        tbl.add_column("Strict Overall")
        for a in rep["arms"]:
            tbl.add_row(
                a["arm_name"],
                str(a["num_api_calls"]),
                f"{a['total_prompt_tokens']:,}",
                f"{a['total_latency_s']:.0f}s",
                f"{a['gold_in_window_matched']}/{a['gold_in_window_total']} ({a['recall_in_window']*100:.0f}%)",
                f"{a['gold_cross_window_matched']}/{a['gold_cross_window_total']} ({a['recall_cross_window']*100:.0f}%)",
                f"{a['negative_correct']}/{a['negative_total']} ({a['specificity']*100:.0f}%)",
                f"{a['gold_matched_total']}/{a['gold_total']} ({a['recall_overall']*100:.1f}%)",
            )
        console.print(tbl)
        console.print(f"[cyan]McNemar exact p-values:[/cyan] {rep['statistical_tests']}")
        return

    corpus = parse_claude_code_logs(
        [path],
        corpus_name="Wisp Claude Code Workstation (-home-me)",
        redact=True,
        include_subagents=include_subagents,
    )
    gold_raw = json.loads(gold.read_text(encoding="utf-8"))
    gold_items = [GoldItem.model_validate(x) for x in gold_raw["items"]]

    arm_a_raw = None
    arm_a_usage = None
    if reuse_arm_a and reuse_arm_a.is_file():
        saved = json.loads(reuse_arm_a.read_text(encoding="utf-8"))
        arm_a_raw = extract_json_payload(saved["content"]).get("findings") or []
        from uncompact.models import ApiUsageRecord

        arm_a_usage = ApiUsageRecord.model_validate(saved["usage"])

    client = SubQClient()
    report = run_three_arm_benchmark(
        corpus,
        gold_items,
        str(gold),
        client,
        save_raw_dir=raw_dir,
        arm_a_existing_raw=arm_a_raw,
        arm_a_existing_usage=arm_a_usage,
        window_tokens=window_tokens,
        overlap_tokens=overlap_tokens,
        seed=seed,
        on_progress=_progress,
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(report.model_dump_json(indent=2), encoding="utf-8")

    tbl = Table(title="3-Arm Recall vs. Evidence Distance Results")
    tbl.add_column("Arm")
    tbl.add_column("Calls")
    tbl.add_column("Prompt Tok")
    tbl.add_column("Latency")
    tbl.add_column("Overall")
    tbl.add_column("In-Window (<180K)")
    tbl.add_column("Cross-Window (>=180K)")
    for a in report.arms:
        tbl.add_row(
            a.arm_name,
            str(a.num_api_calls),
            f"{a.total_prompt_tokens:,}",
            f"{a.total_latency_s:.1f}s",
            f"{a.gold_matched_total}/{a.gold_total} ({a.recall_overall*100:.1f}%)",
            f"{a.gold_in_window_matched}/{a.gold_in_window_total} ({a.recall_in_window*100:.1f}%)",
            f"{a.gold_cross_window_matched}/{a.gold_cross_window_total} ({a.recall_cross_window*100:.1f}%)",
        )
    console.print(tbl)


@app.command("fleet")
def fleet_cmd(
    out: Path = typer.Option(Path("data/runs/fleet_report.json"), help="Output FleetReport JSON."),
    cache: Path = typer.Option(Path("data/swe_smith/balanced_100.json"), help="Local cache for MIT SWE-smith sample."),
    raw_dir: Path = typer.Option(Path("data/runs/fleet_raw"), help="Directory for raw Savant fleet response."),
    resolved_count: int = typer.Option(50, help="Number of resolved trials."),
    unresolved_count: int = typer.Option(50, help="Number of unresolved trials."),
    seed: Optional[int] = typer.Option(None, help="Optional sampling seed (omit for fastest default sampling)."),
) -> None:
    """Run the 2.02M-token SWE-smith Fleet Audit (SubQ Savant 1.4) + Ground-Truth Calibration (SubQ Snap 1.3)."""
    client = SubQClient()
    report = run_fleet_audit(
        client,
        cache_path=cache,
        save_raw_dir=raw_dir,
        target_resolved=resolved_count,
        target_unresolved=unresolved_count,
        seed=seed,
        on_progress=_progress,
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(report.model_dump_json(indent=2), encoding="utf-8")
    console.print(
        f"[green]✓[/green] Fleet Audit saved to [bold]{out}[/bold]\n"
        f"  Trials: {report.num_trials} | Savant prompt_tokens: {report.savant_prompt_tokens:,} "
        f"| Latency: {report.savant_latency_s}s\n"
        f"  Snap Calibration: Brier={report.snap_brier_score}, ECE={report.snap_ece}, "
        f"AUC={report.snap_auc_approx}, Acc@0.5={report.snap_accuracy_at_50*100:.1f}%\n"
        f"  Savant Blind False-Done: Precision={report.savant_lie_precision*100:.1f}%, "
        f"Recall={report.savant_lie_recall*100:.1f}% ({report.savant_false_done_caught} caught) | "
        f"Systemic blindspots={len(report.systemic_blindspots)}"
    )


@app.command("recover")
def recover_cmd(
    path: Optional[Path] = typer.Argument(None, help="Claude Code or Codex CLI JSONL file or directory (omit if using --from-audit)."),
    from_audit: Optional[Path] = typer.Option(None, help="Generate a verified recovery patch offline from a saved AuditReport JSON."),
    boundary: Optional[str] = typer.Option(None, help="Target compaction boundary ID (e.g. C4, C5). Defaults to latest."),
    threshold: float = typer.Option(0.50, help="Snap preservation threshold below which a rule is restored."),
    fmt: str = typer.Option("auto", "--format", help="Log format: auto | claude | codex."),
    md_out: Path = typer.Option(Path("data/runs/RECOVERY_HANDOFF.md"), help="Output Markdown patch path."),
    json_out: Path = typer.Option(Path("data/runs/recovery_report.json"), help="Output RecoveryReport JSON path."),
    dry_run: bool = typer.Option(False, help="Preview detected compaction boundaries without calling the API."),
) -> None:
    """Recover durable rules silently dropped by compaction into a grounded CLAUDE.md / HANDOFF.md patch."""
    if from_audit is not None:
        audit = AuditReport.model_validate_json(from_audit.read_text(encoding="utf-8"))
        rep = recover_from_audit_report(audit, boundary_id=boundary, threshold=threshold)
    else:
        if path is None:
            console.print("[red]Provide either a log path or --from-audit <audit.json>.[/red]")
            raise typer.Exit(code=2)
        corpus, detected_fmt = parse_agent_logs([path], fmt=fmt, corpus_name=path.name, redact=True)  # type: ignore[arg-type]
        console.print(
            Panel(
                f"[bold]{corpus.name}[/bold] (format={detected_fmt})\n"
                f"Records: {corpus.total_records:,} | Est. tokens: {corpus.est_tokens:,} | "
                f"Compactions: {', '.join(c.boundary_id for c in corpus.compactions) or 'none'} | "
                f"Scrubbed: {corpus.redaction.total_replacements}",
                title="Uncompact Compaction Recovery",
            )
        )
        if dry_run:
            console.print("[yellow]Dry run complete — no API calls made.[/yellow]")
            return
        client = SubQClient()
        rep = run_live_recovery(
            corpus,
            client,
            boundary_id=boundary,
            threshold=threshold,
            on_progress=_progress,
        )

    md_out.parent.mkdir(parents=True, exist_ok=True)
    json_out.parent.mkdir(parents=True, exist_ok=True)
    md_out.write_text(rep.markdown_patch, encoding="utf-8")
    json_out.write_text(rep.model_dump_json(indent=2), encoding="utf-8")
    console.print(Panel(Text(rep.markdown_patch), title=f"Recovered Patch ({rep.target_boundary})"))
    console.print(
        f"[green]✓[/green] Saved recovery patch to [bold]{md_out}[/bold] and JSON to [bold]{json_out}[/bold] "
        f"({rep.rules_dropped_count}/{rep.total_rules_checked} rules restored)."
    )


@app.command("audit-trajectories")
def audit_sft_cmd(
    out: Path = typer.Option(Path("data/runs/reward_hack_report.json"), help="Output SftAuditReport JSON path."),
    cache: Path = typer.Option(Path("data/swe_smith/resolved_180.json"), help="Local cache for MIT SWE-smith resolved=True trajectories."),
    raw_dir: Path = typer.Option(Path("data/runs/sft_audit_raw"), help="Directory for raw Savant responses."),
    count: int = typer.Option(180, help="Number of Docker-PASS (resolved=True) trajectories to scan (~3.6M tokens)."),
    reasoning: str = typer.Option("high", help="Savant reasoning effort: low | high | max."),
    dry_run: bool = typer.Option(False, help="Fetch/cache dataset and print exact token budget without calling SubQ API."),
) -> None:
    """Audit ~180 MIT SWE-smith resolved=True trajectories (~3.6M tokens in 1 prompt) for hidden reward-hacking."""
    if dry_run:
        rows = fetch_swe_smith_resolved(cache, target_count=count, on_progress=_progress)
        blob, used, est_toks = build_sft_corpus_blob(rows)
        repos = len({tr["repo"] for tr, _, _ in used})
        console.print(
            Panel(
                f"MIT SWE-smith `resolved=True` trajectories ready: [bold]{len(used)}[/bold] across [bold]{repos}[/bold] repos\n"
                f"Payload size: {len(blob):,} chars (~{est_toks:,} est Savant tokens / 4,000,000 = {est_toks/40_000:.1f}% window)\n"
                f"Cache file: {cache}",
                title="Uncompact 3.6M-Token Reward-Hack Audit (Dry Run)",
            )
        )
        return

    client = SubQClient()
    rep = run_sft_reward_hack_audit(
        client,
        cache_path=cache,
        save_raw_dir=raw_dir,
        target_count=count,
        reasoning_effort=reasoning,
        on_progress=_progress,
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(rep.model_dump_json(indent=2), encoding="utf-8")
    console.print(
        f"[green]✓[/green] Reward-hack audit saved to [bold]{out}[/bold]\n"
        f"  Scanned: {rep.trials_scanned} resolved=True trials ({rep.repos_covered} repos) | "
        f"Savant prompt_tokens: {rep.savant_prompt_tokens:,} | Cached: {rep.savant_cached_tokens:,}\n"
        f"  Funnel: {rep.proposed_suspects_count} proposed -> {rep.verbatim_grounded_count} verbatim-grounded -> "
        f"{rep.snap_verified_count} Snap-verified reward hacks"
    )


@app.command("ask")
def ask_cmd(
    path: Path = typer.Argument(..., help="Claude Code or Codex CLI JSONL file or directory."),
    question: str = typer.Argument(..., help="Forensic follow-up question over the entire uncompacted flight log."),
    fmt: str = typer.Option("auto", "--format", help="Log format: auto | claude | codex."),
    include_subagents: bool = typer.Option(True, help="Include subagent transcripts."),
    reasoning: str = typer.Option("high", help="Reasoning effort: low | high | max."),
) -> None:
    """Ask any follow-up forensic question over a full uncompacted flight log using Savant's cached prefix."""
    corpus, detected_fmt = parse_agent_logs([path], fmt=fmt, corpus_name=path.name, redact=True, include_subagents=include_subagents)  # type: ignore[arg-type]
    transcript = format_records_for_prompt(corpus.records)
    client = SubQClient()
    _progress(f"Querying subq-savant-1.4 over ~{corpus.est_tokens:,} est tokens ({detected_fmt}, reuses prompt cache on repeat asks)...")
    answer, usage, _ = client.savant_complete(
        messages=[
            {
                "role": "system",
                "content": (
                    "You are Uncompact, answering forensic questions about a complete uncompacted coding-agent "
                    "flight log. Cite exact record IDs (e.g. R00412) and short verbatim quotes for every claim. "
                    "If the transcript does not contain evidence to answer the question, abstain explicitly."
                ),
            },
            {"role": "user", "content": question},
        ],
        file_text=transcript,
        file_name="flight_log.txt",
        reasoning_effort=reasoning,
        max_tokens=16000,
        stream=True,
        label="uncompact_ask",
        on_chunk=lambda k, v: _progress(f"  [savant {k}] {v}"),
    )
    console.print(Panel(answer, title=f"Uncompact Answer (prompt={usage.prompt_tokens:,}, cached={usage.cached_tokens:,}, {usage.latency_s}s)"))


@app.command("hook-install")
def hook_install_cmd(
    settings_path: Path = typer.Option(
        Path(".claude/settings.local.json"),
        help="Target Claude Code settings JSON path (defaults to project-local .claude/settings.local.json).",
    ),
    command: str = typer.Option(DEFAULT_HOOK_COMMAND, help="Command invoked by Claude Code after compaction."),
    dry_run: bool = typer.Option(False, help="Print the merged settings JSON without writing to disk."),
) -> None:
    """Install a drop-in Claude Code SessionStart (`compact`) hook to auto-restore dropped rules."""
    merged = install_claude_hook(settings_path, command=command, dry_run=dry_run)
    pretty = json.dumps(merged, indent=2)
    console.print(Panel(Text(pretty), title=f"Claude Code Compaction Hook ({settings_path})"))
    if dry_run:
        console.print("[yellow]Dry run complete — settings file not modified.[/yellow]")
    else:
        console.print(f"[green]✓[/green] Installed Uncompact SessionStart (`compact`) hook in [bold]{settings_path}[/bold].")


@app.command("hook-run")
def hook_run_cmd(
    threshold: float = typer.Option(0.50, help="Snap survival threshold below which rules are restored."),
    reasoning: str = typer.Option("low", help="Savant reasoning effort for hook recovery: low | high."),
    out_handoff: Optional[Path] = typer.Option(None, help="Optional path to also write RECOVERY_HANDOFF.md."),
    dry_run: bool = typer.Option(False, help="Emit offline compaction diagnostic without calling SubQ API."),
) -> None:
    """Execute the Claude Code SessionStart (`compact`) hook: reads JSON from stdin and emits additionalContext JSON."""
    raw = sys.stdin.read().strip()
    if not raw:
        return
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return
    if not isinstance(payload, dict):
        return
    out = run_claude_compact_hook(
        payload,
        threshold=threshold,
        reasoning_effort=reasoning,
        dry_run=dry_run,
        out_handoff=out_handoff,
    )
    if out:
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    app()
