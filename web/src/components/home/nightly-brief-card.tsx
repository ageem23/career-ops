"use client";

import Link from "next/link";
import { CircleAlert, CircleCheck, CircleHelp, Moon, TriangleAlert } from "lucide-react";
import AssistantMarkdown from "@/components/assistant-markdown";
import { ClaudeCodeMenu } from "@/components/claude-code-menu";
import { useClaudeCwd } from "@/components/claude-cwd";
import { briefFixPrompt } from "@/lib/claude-code-handoff.mjs";
import { isOpenVerdict } from "@/lib/nightly-brief.mjs";
import type { BriefItem, FirstPassEntry, LatestBrief, NightlyBrief } from "@/lib/nightly-brief-server";

// "Check last night's batch run", answered on the Today page. The 04:00 nightly
// job writes the brief (morning-brief.mjs): facts from the run logs, batch state,
// reports and tracker, plus a short Claude summary of them. This only renders it.

const STATUS = {
  ok: { Icon: CircleCheck, label: "Clean run", tone: "text-emerald-800 dark:text-emerald-400" },
  attention: { Icon: TriangleAlert, label: "Check", tone: "text-amber-800 dark:text-amber-400" },
  problem: { Icon: CircleAlert, label: "Needs you", tone: "text-red-700 dark:text-red-400" },
} as const;

const plain = (s: string | null | undefined) => (s ?? "").replace(/\*\*/g, "").trim();

function itemHref(r: BriefItem): string | null {
  const n = r.trackerRow ?? (r.report ? Number(r.report) : null);
  return n ? `/pipeline/${n}` : null;
}

function ItemRow({ r }: { r: BriefItem }) {
  const href = itemHref(r);
  const who = (
    <>
      <span className="font-medium text-foreground">{r.company || "?"}</span>
      {r.role && <span className="text-muted"> · {r.role}</span>}
    </>
  );
  return (
    <li className="flex items-baseline gap-2 text-sm">
      <span className="w-8 shrink-0 font-mono text-xs tabular-nums text-brand-text">{r.score != null ? r.score.toFixed(1) : "—"}</span>
      <span className="min-w-0 flex-1">
        {href ? <Link href={href} className="hover:underline">{who}</Link> : who}
        {r.reEvaluated && <span className="text-xs text-faint"> · re-evaluation of #{r.reEvaluated.trackerRow}</span>}
        {r.verdict && <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{plain(r.verdict)}</span>}
      </span>
    </li>
  );
}

const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));
const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : "±0");

type Stat = { label: string; value: number | null | undefined; before?: number | null; typical?: number | null; bad?: boolean; note?: string };

/** Last night's scan volume, LinkedIn and evaluations, each against the night before. */
function ScanStats({ brief }: { brief: NightlyBrief }) {
  const scan = brief.scan;
  if (!scan) return null;
  const t = scan.tonight;
  const pe = scan.previousEvaluations;
  const typical = scan.typical;
  const linkedin = t.linkedin.read ?? t.linkedin.newSeen;
  const linkedinTypical = t.linkedin.read != null ? typical.linkedinRead : typical.linkedinNewSeen;
  const linkedinBefore = t.linkedin.read != null ? scan.previous?.linkedin.read : scan.previous?.linkedin.newSeen;
  const stats: Stat[] = [
    { label: "Postings found", value: t.ran ? t.found : null, before: scan.previous?.found, typical: typical.found, note: t.ran ? undefined : "scan did not run" },
    {
      label: t.linkedin.read != null ? "From LinkedIn" : "New from LinkedIn",
      value: t.ran ? linkedin : null,
      before: linkedinBefore,
      typical: linkedinTypical,
      bad: t.ran && linkedin === 0 && Boolean(linkedinTypical),
      note: scan.linkedinZeroStreak > 1 ? `nothing for ${scan.linkedinZeroStreak} nights` : undefined,
    },
    {
      label: "Evaluated",
      value: brief.counts.evaluated,
      before: pe?.evaluated,
      note: brief.counts.evaluatedLinkedIn != null ? `${brief.counts.evaluatedLinkedIn} from LinkedIn` : undefined,
    },
    { label: "Failed", value: brief.counts.failed, before: pe?.failed, bad: brief.counts.failed > 0 },
  ];
  return (
    <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stats.map((s) => (
        <div key={s.label} className="rounded-xl border border-border bg-background/60 px-3 py-2">
          <dt className="text-xs text-faint">{s.label}</dt>
          <dd className={`font-mono text-lg tabular-nums ${s.bad ? "text-red-700 dark:text-red-400" : "text-foreground"}`}>{fmt(s.value)}</dd>
          <dd className="text-xs text-muted">
            {s.before != null && s.value != null ? <>prev {fmt(s.before)} ({signed(s.value - s.before)})</> : s.before != null ? <>prev {fmt(s.before)}</> : null}
            {s.typical != null && <span className="block text-faint">typical {fmt(s.typical)}</span>}
            {s.note && <span className="block text-faint">{s.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const VERDICT = {
  needs_you: { label: "Needs you", Icon: CircleAlert, tone: "text-red-700 dark:text-red-400" },
  unclear: { label: "Unclear", Icon: CircleHelp, tone: "text-amber-800 dark:text-amber-400" },
  resolved: { label: "Resolved", Icon: CircleCheck, tone: "text-emerald-800 dark:text-emerald-400" },
  false_alarm: { label: "False alarm", Icon: CircleCheck, tone: "text-muted" },
} as const;

/**
 * The nightly first pass: each flagged item with the verdict, evidence and
 * proposed fix the 04:00 run reached, and a handoff into an interactive Claude
 * Code session that re-checks it and applies the fix once the user agrees. The
 * dashboard itself never runs a fix.
 */
function FirstPass({ entries, latest }: { entries: FirstPassEntry[]; latest: LatestBrief }) {
  const cwd = useClaudeCwd();
  const open = entries.filter((e) => isOpenVerdict(e.verdict));
  const closed = entries.filter((e) => !isOpenVerdict(e.verdict));
  const ctx = { briefFile: latest.file, date: latest.brief.date };
  return (
    <div className="mt-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-medium text-faint">First pass on flagged items</h3>
        {open.length > 1 && (
          <span className="ml-auto">
            <ClaudeCodeMenu
              cwd={cwd}
              label={`Work through all ${open.length}`}
              items={[{ label: `Work through all ${open.length} in Claude Code`, hint: "One session, one item at a time; nothing changes until you agree.", prompt: briefFixPrompt({ ...ctx, openCount: open.length }) }]}
            />
          </span>
        )}
      </div>
      {open.length === 0 && <p className="text-sm text-muted">Nothing needs you: every flagged item was checked and cleared.</p>}
      <ul className="grid gap-3">
        {open.map((e) => {
          const v = VERDICT[e.verdict];
          return (
            <li key={e.item} className="rounded-xl border border-border bg-background/60 px-3 py-2.5">
              <div className="flex flex-wrap items-start gap-2">
                <span className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${v.tone}`}>
                  <v.Icon className="size-3.5" /> {v.label}
                </span>
                <span className="min-w-0 flex-1 text-sm font-medium text-foreground">{e.title}</span>
                <ClaudeCodeMenu
                  cwd={cwd}
                  label="Fix in Claude Code"
                  items={[{ label: "Fix this in Claude Code", hint: "Re-checks the evidence, proposes the fix, and applies it once you agree.", prompt: briefFixPrompt({ ...ctx, entry: e }) }]}
                />
              </div>
              {e.evidence && <p className="mt-1.5 break-words text-xs text-muted">{e.evidence}</p>}
              {e.fix && (
                <p className="mt-1.5 break-words text-xs text-muted">
                  <span className="font-medium text-foreground">Proposed fix:</span> {e.fix}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {closed.length > 0 && (
        <ul className="mt-2 grid gap-1 text-xs text-muted">
          {closed.map((e) => {
            const v = VERDICT[e.verdict];
            return (
              <li key={e.item} className="flex items-start gap-1.5">
                <v.Icon className={`mt-0.5 size-3 shrink-0 ${v.tone}`} />
                <span className="min-w-0 break-words"><span className={v.tone}>{v.label}:</span> {e.title}{e.evidence ? ` — ${e.evidence}` : ""}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Flagged items with no first pass (the summary call failed or found too many): hand them all over. */
function InvestigateAll({ latest, count }: { latest: LatestBrief; count: number }) {
  const cwd = useClaudeCwd();
  return (
    <ClaudeCodeMenu
      cwd={cwd}
      label="Investigate in Claude Code"
      items={[{ label: `Investigate ${count === 1 ? "this item" : `these ${count} items`} in Claude Code`, hint: "Checks each one, proposes a fix, and applies it once you agree.", prompt: briefFixPrompt({ briefFile: latest.file, date: latest.brief.date }) }]}
    />
  );
}

export function NightlyBriefCard({ latest }: { latest: LatestBrief }) {
  const { brief, freshness } = latest;
  const s = STATUS[brief.status] ?? STATUS.attention;
  // With a first pass, its verdicts replace the raw flags they answer; any
  // flag beyond the nightly investigation cap is still listed below.
  const firstPass = brief.firstPass?.length ? brief.firstPass : null;
  const covered = new Set(firstPass?.flatMap((e) => e.coveredTexts) ?? []);
  const remaining = brief.issues.filter((i) => !covered.has(i.text));
  const errors = remaining.filter((i) => i.level === "error");
  const warns = remaining.filter((i) => i.level === "warn");
  const dateLabel = new Date(`${brief.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

  return (
    <section aria-labelledby="nightly-brief-title" className="mt-6 rounded-2xl border border-border bg-surface/40 px-5 py-5 md:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <Moon className="size-4 text-brand-text" />
        <h2 id="nightly-brief-title" className="text-sm font-semibold uppercase tracking-[0.16em] text-muted">Last night&apos;s batch</h2>
        <span className="text-xs text-faint">· {dateLabel}</span>
        <span className={`ml-auto inline-flex items-center gap-1 text-xs font-medium ${s.tone}`}>
          <s.Icon className="size-3.5" /> {s.label}
        </span>
      </div>

      {!freshness.current && (
        <p role="status" className="mt-2 text-xs text-amber-800 dark:text-amber-400">
          No brief was written this morning; this is the latest one
          {freshness.daysOld ? `, from ${freshness.daysOld} day${freshness.daysOld === 1 ? "" : "s"} ago` : ""}. The 04:00 job may not have run or finished.
        </p>
      )}

      <p className="mt-2 text-base font-medium text-foreground">{brief.headline}</p>

      <ScanStats brief={brief} />

      {brief.summary?.text ? (
        <div className="report-prose mt-3 text-sm text-muted [&_*]:my-1.5 [&>:first-child]:mt-0 [&>:last-child]:mb-0">
          <AssistantMarkdown text={brief.summary.text} />
        </div>
      ) : brief.summary?.error ? (
        <p className="mt-2 text-xs text-faint">The written summary failed ({brief.summary.error.slice(0, 160)}); the facts below are complete.</p>
      ) : null}

      {firstPass && <FirstPass entries={firstPass} latest={latest} />}

      {!firstPass && remaining.length > 0 && (
        <div className="mt-4 flex justify-end">
          <InvestigateAll latest={latest} count={remaining.length} />
        </div>
      )}

      {errors.length > 0 && (
        <ul className="mt-4 grid gap-1.5">
          {errors.slice(0, 5).map((i, k) => (
            <li key={k} className="flex items-start gap-1.5 text-sm text-red-700 dark:text-red-400">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> <span className="min-w-0 break-words">{i.text}</span>
            </li>
          ))}
          {errors.length > 5 && <li className="text-xs text-faint">+{errors.length - 5} more under Details</li>}
        </ul>
      )}

      <div className="mt-4">
        <h3 className="mb-2 text-xs font-medium text-faint">Worth a look (4.0+)</h3>
        {brief.topPicks.length ? (
          <ul className="grid gap-2">{brief.topPicks.map((r) => <ItemRow key={r.report ?? r.batchId} r={r} />)}</ul>
        ) : (
          <p className="text-sm text-muted">Nothing scored 4.0 or higher last night.</p>
        )}
      </div>

      <details className="group mt-4">
        <summary className="cursor-pointer text-xs font-medium text-muted hover:text-brand-text max-sm:min-h-[44px]">Details</summary>
        <div className="mt-3 grid gap-4">
          {brief.nextBest.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-medium text-faint">Next best</h3>
              <ul className="grid gap-2">{brief.nextBest.map((r) => <ItemRow key={r.report ?? r.batchId} r={r} />)}</ul>
            </div>
          )}
          {(errors.length > 5 || warns.length > 0) && (
            <div>
              <h3 className="mb-2 text-xs font-medium text-faint">Other things to check</h3>
              <ul className="grid gap-1.5 text-sm text-muted">
                {[...errors.slice(5), ...warns].map((i, k) => (
                  <li key={k} className="flex items-start gap-1.5">
                    {i.level === "error" ? <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-red-700 dark:text-red-400" /> : <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-800 dark:text-amber-400" />}
                    <span className="min-w-0 break-words">{i.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brief.notCompleted.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-medium text-faint">Did not complete</h3>
              <ul className="grid gap-1.5 text-sm text-muted">
                {brief.notCompleted.map((r) => (
                  <li key={r.batchId ?? r.report} className="break-words">
                    <span className="text-foreground">{r.company || "?"}</span>
                    {r.role && <> · {r.role}</>} — {r.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-xs font-medium text-faint">Runs</h3>
            <ul className="grid gap-1 text-sm text-muted">
              {brief.runs.map((r) => (
                <li key={r.key}>
                  {r.ran ? (r.finished ? "✅" : "❌") : "❌"} {r.label}:{" "}
                  {!r.ran
                    ? "did not run"
                    : [
                        r.finished ? `finished ${r.finishedAt}` : "did not finish",
                        r.scan?.added != null ? `${r.scan.added} new offers found` : null,
                        r.imported != null ? `imported ${r.imported} of ${r.pendingSeen} pending` : null,
                      ].filter(Boolean).join(", ")}
                </li>
              ))}
            </ul>
            {brief.counts.pendingLeft ? <p className="mt-1 text-xs text-faint">{brief.counts.pendingLeft} offer(s) still waiting in the pipeline.</p> : null}
          </div>
          {brief.health.ran && (
            <p className="text-xs text-faint">
              Tracker health check:{" "}
              {brief.health.baseline
                ? "baseline recorded; later briefs list only new warnings."
                : brief.health.newWarningCount
                  ? `${brief.health.newWarningCount} new warning(s), ${brief.health.recurringCount} recurring.`
                  : `no new warnings (${brief.health.recurringCount} recurring).`}
            </p>
          )}
        </div>
      </details>
    </section>
  );
}
