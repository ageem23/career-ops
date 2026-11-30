"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noMarkdownImages } from "@/lib/markdown-options.mjs";
import { ArrowLeft, ArrowRight, Loader2, Wrench, CircleDot, Check, X, CirclePause, SquareTerminal } from "lucide-react";
import { useClaudeCwd } from "@/components/claude-cwd";
import { claudeCodeLinks, jobErrorPrompt } from "@/lib/claude-code-handoff.mjs";
import { useHandoff } from "@/lib/use-handoff-cli";
import { HandoffStatusLine } from "@/components/claude-code-menu";
import { evaluationGateForJob, isLegacyMissingReportMessage, jobOutputForDisplay } from "@/lib/job-gate.mjs";
import { repairState } from "@/lib/job-repair.mjs";
import { notFound, useSearchParams } from "next/navigation";
import { useJobs } from "@/components/jobs/job-store";
import { missingWorker } from "@/lib/job-route.mjs";
import JobLoading from "./loading";
import { BackLink } from "@/components/back-link";
import { pipelineQuery } from "@/lib/pipeline-navigation.mjs";
import { workerTabTitle } from "@/lib/tab-title.mjs";
import { HeroGlow } from "@/components/hero-glow";
import { Badge } from "@/components/ui/badge";

const DEBUG_CLASS =
  "inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]";

export default function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { jobs, ready } = useJobs();
  const claudeCwd = useClaudeCwd();
  const handoff = useHandoff();
  const job = jobs.find((j) => j.id === id);
  const query = pipelineQuery(useSearchParams().toString());
  const pipelineHref = `/pipeline${query ? `?${query}` : ""}`;
  // The application this worker belongs to: the page it was started from
  // (CV, cover, research runs), or for an evaluation the tracker row its
  // report landed in — looked up, since tracker # and report # can differ.
  const launchedFrom = /^\/pipeline\/(\d+)(?:[/?#]|$)/.exec(job?.page ?? "")?.[1] ?? null;
  const reportN = job?.status === "done" ? job.reportN ?? null : null;
  const [resolved, setResolved] = useState<{ report: number; n: string | null } | null>(null);
  useEffect(() => {
    if (launchedFrom || reportN == null) return;
    let live = true;
    fetch(`/api/report/app?report=${reportN}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => live && setResolved({ report: reportN, n: typeof b?.n === "string" ? b.n : null }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [launchedFrom, reportN]);
  const appN = launchedFrom ?? (resolved && resolved.report === reportN ? resolved.n : null);
  const appHref = appN ? `/pipeline/${appN}${query ? `?${query}` : ""}` : null;
  // Client page, so no generateMetadata: lead the tab with this worker's company.
  const jobTitle = job?.title;
  useEffect(() => {
    if (jobTitle) document.title = workerTabTitle(jobTitle);
  }, [jobTitle]);

  if (!ready) return <JobLoading />;
  if (missingWorker({ ready, ids: jobs.map((j) => j.id), id })) notFound();
  if (!job) notFound();

  const gate = evaluationGateForJob(job);
  const debugPrompt = () => jobErrorPrompt({
    id: job.id,
    kind: job.kind,
    title: job.title,
    subtitle: job.subtitle,
    input: job.input,
    page: job.page,
    error: job.steps.at(-1)?.label,
    steps: job.steps.slice(0, -1).map((s) => (s.kind === "tool" ? `Using ${s.label}` : s.label)),
    output: job.text,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
  });
  const repair = repairState(job);
  const displayOutput = jobOutputForDisplay(job);
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <BackLink href={pipelineHref} className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-brand-text">
        <ArrowLeft className="size-4" /> Pipeline
      </BackLink>

      <section className="dot-bg relative mt-5 overflow-hidden rounded-2xl border border-border bg-surface/40 px-6 py-7">
        {job.status === "running" && <HeroGlow />}
        <div className="relative z-10">
          <p className="flex items-center gap-2 font-mono text-xs uppercase tracking-[0.18em] text-faint">
            {job.status === "running" ? (
              <><Loader2 className="size-3 animate-spin text-brand-text" /> working</>
            ) : gate || job.status === "gated" ? (
              <><CirclePause className="size-3 text-amber-500" /> needs review</>
            ) : job.status === "done" ? (
              <><Check className="size-3 text-emerald-500" /> done</>
            ) : repair === "repaired" ? (
              <><Wrench className="size-3 text-zinc-400" /> fixed by repair run</>
            ) : repair === "running" ? (
              <><Wrench className="size-3 text-zinc-400" /> failed, repair running</>
            ) : (
              <><X className="size-3 text-red-400" /> error</>
            )}
          </p>
          <h1 className="mt-2 font-display text-2xl tracking-tight text-landing">{job.title}</h1>
          {job.subtitle && <p className="mt-1 text-sm text-muted">{job.subtitle}</p>}
          {repair && job.repair && (
            <p className="mt-3 text-sm text-muted">
              {repair === "repaired"
                ? "The CV checks refused some lines of this run, so an automatic repair run reworded them and generated the PDF. Nothing more to do here."
                : repair === "running"
                  ? "The CV checks refused some lines of this run. An automatic repair run is rewording them now."
                  : "The CV checks refused some lines of this run, and the automatic repair run did not finish either."}{" "}
              <Link href={`/jobs/${job.repair.id}${query ? `?${query}` : ""}`} className="text-foreground underline-offset-2 hover:underline">
                Open the repair run
              </Link>
            </p>
          )}
          {job.repairOf && (
            <p className="mt-3 text-sm text-muted">
              Automatic repair of a run the CV checks refused.{" "}
              <Link href={`/jobs/${job.repairOf}${query ? `?${query}` : ""}`} className="text-foreground underline-offset-2 hover:underline">
                Open the refused run
              </Link>
            </p>
          )}
          {job.status === "done" && job.result?.score != null && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              <Badge tone={job.result.tone}>{job.result.score}/5</Badge>
              {job.result.summary && <span className="text-sm text-muted">{job.result.summary}</span>}
            </div>
          )}
          {job.status === "error" && repair !== "repaired" && repair !== "running" && claudeCwd && (handoff.kind === "cli" ? (
            <span className="mr-2 mt-4 inline-flex flex-col items-start gap-1.5">
              <button
                type="button"
                onClick={() => handoff.launch(debugPrompt(), `debug ${job.kind ?? "run"}`)}
                disabled={handoff.status.phase === "pending"}
                aria-busy={handoff.status.phase === "pending"}
                title={`Open ${handoff.name} in a new terminal and have it read this run's error, steps and output from a file.`}
                className={`${DEBUG_CLASS} disabled:opacity-60`}
              >
                <SquareTerminal className="size-4" /> Debug in {handoff.name}
              </button>
              <HandoffStatusLine status={handoff.status} />
            </span>
          ) : (
            <a
              href={claudeCodeLinks({
                cwd: claudeCwd,
                prompt: debugPrompt(),
              }).terminal}
              title="Open a Claude Code terminal with this run's error, steps and output typed in. Nothing runs until you press Enter."
              className={`mr-2 mt-4 ${DEBUG_CLASS}`}
            >
              <SquareTerminal className="size-4" /> Debug in Claude Code
            </a>
          ))}
          {appHref && job.status !== "running" && (
            <Link
              href={appHref}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-sm font-medium text-brand-foreground shadow-sm transition-colors hover:bg-brand-200 max-sm:min-h-[44px]"
            >
              Open application #{appN} <ArrowRight className="size-4" />
            </Link>
          )}
        </div>
      </section>

      {gate && (
        <section aria-label="Evaluation needs review" className="mt-5 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-5">
          <h2 className="font-medium text-foreground">{gate.confirmationRequired ? "Review your conditions before continuing" : "Evaluation stopped by your conditions"}</h2>
          <p className="mt-2 text-sm text-muted">{gate.message}</p>
          <p className="mt-2 text-sm text-muted">
            {gate.legacy ? "The saved output records an evaluation stop. The earlier run's process exit could not be verified; its technical details are kept below." : "No score or evaluation report was created. Your conditions were kept."}
          </p>
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("co-assistant"))} className="mt-3 rounded-md border border-border bg-surface px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover">
            Open assistant to review
          </button>
          {gate.legacy && (
            <details className="mt-3 text-sm text-muted">
              <summary className="cursor-pointer font-medium">Earlier run details</summary>
              <p className="mt-2 break-words">{job.steps.at(-1)?.label}</p>
            </details>
          )}
        </section>
      )}

      <ol className="mt-6 space-y-2">
        {job.steps.map((s, i) => (
          <li key={i} className="flex items-start gap-2.5 text-sm">
            {s.kind === "tool" ? (
              <Wrench className="mt-0.5 size-3.5 shrink-0 text-brand-text" />
            ) : (
              <CircleDot className="mt-0.5 size-3.5 shrink-0 text-faint" />
            )}
            <span className={s.kind === "tool" ? "font-medium" : "text-muted"}>
              {gate?.legacy && isLegacyMissingReportMessage(s.label)
                ? "Earlier run returned no report. Review the recorded stop and technical details above."
                : s.kind === "tool" ? `Using ${s.label}` : s.label}
            </span>
          </li>
        ))}
        {job.status === "running" && (
          <li className="flex items-center gap-2.5 text-sm text-muted">
            <Loader2 className="size-3.5 animate-spin text-brand-text" /> thinking…
          </li>
        )}
      </ol>

      {job.text && (
        <div className="mt-8">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">Output</h2>
          <div className="report-prose mt-3 rounded-2xl border border-border bg-surface/40 p-5">
            <ReactMarkdown remarkPlugins={[remarkGfm]} {...noMarkdownImages}>{displayOutput}</ReactMarkdown>
          </div>
          {displayOutput !== job.text && (
            <details className="mt-3 text-sm text-muted">
              <summary className="cursor-pointer font-medium">Raw worker output</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg border border-border p-3 text-xs">{job.text}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
