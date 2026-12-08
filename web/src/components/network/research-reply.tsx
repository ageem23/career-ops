"use client";

import { useMemo, useState } from "react";
import { Check, ExternalLink, Loader2, TriangleAlert, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DeepPromptActions, type PromptActionLabels } from "@/components/deep-prompt-actions";
import { cn } from "@/lib/cn";
import { employerYears, profileHref, type NetworkPerson } from "@/lib/network-view.mjs";
import { MAX_RESEARCH_PEOPLE, buildHistoryPrompt, newResearchRows, parseHistoryReply, sameCompany } from "@/lib/network-research.mjs";
import { errorOf, networkAction, personId } from "@/components/network/network-api";

export const HISTORY_PROMPT_LABELS: PromptActionLabels = {
  copy: "Copy history prompt",
  copyTitle: "Copy the employer-history research prompt",
  open: "Research history in Claude",
  noun: "History prompt",
  fallback: "“Show the prompt”",
};

const CONFIDENCE_TONE: Record<string, "good" | "info" | "warn" | "muted"> = { high: "good", medium: "info", low: "warn" };

/** Copy (or open Claude with) the research prompt for these people, with the prompt one click away. */
export function HistoryPromptActions({ people, claudeUrl, compact = false }: { people: NetworkPerson[]; claudeUrl: string; compact?: boolean }) {
  const prompt = useMemo(() => buildHistoryPrompt(people), [people]);
  if (people.length > MAX_RESEARCH_PEOPLE) {
    return <span className="text-xs text-muted">Select {MAX_RESEARCH_PEOPLE} or fewer to research their history in Claude.</span>;
  }
  return (
    <div className="flex flex-col gap-1">
      <DeepPromptActions prompt={prompt} claudeUrl={claudeUrl} labels={HISTORY_PROMPT_LABELS} showCopy={!compact} />
      <details>
        <summary className="cursor-pointer text-xs text-muted hover:text-brand-text">Show the prompt</summary>
        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-background/60 p-3 font-mono text-xs text-foreground">
          {prompt}
        </pre>
      </details>
    </div>
  );
}

/**
 * Paste Claude's research reply, check the employers it found, add the ones
 * you keep. They are saved as web-search suggestions, so each still needs your
 * Confirm in the person's panel before contacto uses it.
 */
export function ResearchReplyDialog({
  people,
  onClose,
  onAdded,
  initialText = "",
  company = "",
}: {
  people: NetworkPerson[];
  onClose: () => void;
  onAdded: (message: string) => Promise<void>;
  /** A reply already in hand (a filed deep research, a pasted contacto reply). */
  initialText?: string;
  /** The application's company: rows that match it are flagged. */
  company?: string;
}) {
  const [text, setText] = useState(initialText);
  const [flipped, setFlipped] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parsed = useMemo(() => parseHistoryReply(text, people), [text, people]);
  // Employers already on file (or ruled out) would be skipped anyway; start them unticked.
  const fresh = useMemo(() => new Set(newResearchRows(parsed.rows)), [parsed]);
  const included = (i: number) => (parsed.rows[i].include && fresh.has(parsed.rows[i])) !== flipped.has(i);
  const chosen = parsed.rows.filter((_, i) => included(i));

  const groups = useMemo(() => {
    const m = new Map<string, { person: NetworkPerson; items: number[] }>();
    parsed.rows.forEach((r, i) => {
      const g = m.get(r.person.key) ?? { person: r.person, items: [] };
      g.items.push(i);
      m.set(r.person.key, g);
    });
    return [...m.values()];
  }, [parsed]);

  async function add() {
    if (!chosen.length || busy) return;
    setBusy(true);
    setError("");
    const r = await networkAction({
      action: "history-add",
      rows: chosen.map((x) => ({
        url: personId(x.person), company: x.company, title: x.title, start: x.start, end: x.end, current: x.current,
        source: "search", source_url: x.source_url, evidence: x.evidence,
      })),
    });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r, "Could not add those employers. Nothing was saved."));
    const n = (k: string) => (Array.isArray(r.body[k]) ? (r.body[k] as unknown[]).length : 0);
    await onAdded(
      `Added ${n("added")} suggested employer(s) to review${n("merged") ? `, filled in years for ${n("merged")} already listed` : ""}${n("skipped") ? `, ${n("skipped")} already on file or ruled out` : ""}. Confirm them under “Needs review” on the Network page.`,
    );
  }

  return (
    <Modal isOpen onClose={onClose} labelledBy="research-reply-title" panelClassName="max-w-3xl">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="research-reply-title" className="font-display text-xl tracking-tight text-landing">
            Add employers from Claude’s reply
          </h2>
          <p className="mt-1 text-sm text-muted">
            Paste Claude’s whole reply, or just its JSON block. Nothing in it is run. Employers you add arrive as suggestions; confirm each
            one in the person’s panel.
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
          <X className="size-4" />
        </Button>
      </div>

      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setFlipped(new Set());
          setError("");
        }}
        rows={groups.length ? 4 : 10}
        placeholder="Paste Claude’s reply here"
        aria-label="Claude’s reply"
        className="mt-4 w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:border-brand/50 focus:outline-none"
      />

      {text.trim() && !parsed.found ? (
        <p className="mt-2 text-xs text-muted">No JSON list found. The reply should end with a ```json block; ask Claude for it if it’s missing.</p>
      ) : null}
      {parsed.found && !parsed.rows.length && !parsed.errors.length ? <p className="mt-2 text-xs text-muted">Claude listed no employers.</p> : null}

      {groups.length ? (
        <div className="mt-4 space-y-4">
          {groups.map((g) => (
            <section key={g.person.key}>
              <h3 className="text-sm font-medium text-foreground">
                {g.person.name}
                <span className="ml-2 text-xs font-normal text-faint">{[g.person.position, g.person.company].filter(Boolean).join(" @ ")}</span>
              </h3>
              <ul className="mt-1.5 space-y-1.5">
                {g.items.map((i) => {
                  const x = parsed.rows[i];
                  const years = employerYears({ start: x.start, end: x.end, current: x.current ? "yes" : "" });
                  const href = profileHref(x.source_url);
                  return (
                    <li key={i}>
                      <label className={cn("flex cursor-pointer items-start gap-2 rounded-md border border-border px-3 py-2", !included(i) && "opacity-60")}>
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={included(i)}
                          onChange={() =>
                            setFlipped((s) => {
                              const next = new Set(s);
                              if (next.has(i)) next.delete(i);
                              else next.add(i);
                              return next;
                            })
                          }
                        />
                        <span className="min-w-0 flex-1 text-sm">
                          <span className="font-medium text-foreground">{x.company}</span>
                          {x.title ? <span className="text-muted"> · {x.title}</span> : null}
                          {years ? <span className="text-faint"> · {years}</span> : null}
                          {company && sameCompany(x.company, company) ? (
                            <Badge tone="good" className="ml-2 align-middle" title={`Matches ${company}, the company you are applying to`}>
                              this company
                            </Badge>
                          ) : null}
                          {!fresh.has(x) ? <span className="ml-2 text-xs text-faint">already on file</span> : null}
                          {x.confidence ? (
                            <Badge tone={CONFIDENCE_TONE[x.confidence]} className="ml-2 align-middle">
                              {x.confidence}
                            </Badge>
                          ) : null}
                          {x.evidence ? <span className="mt-0.5 block text-xs text-muted">{x.evidence}</span> : null}
                          <span className="mt-0.5 block text-xs">
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-0.5 break-all text-brand-text hover:underline"
                              >
                                {new URL(href).hostname} <ExternalLink className="size-3 shrink-0" />
                              </a>
                            ) : (
                              <span className="text-amber-800 dark:text-amber-400">no source link</span>
                            )}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : null}

      {parsed.errors.length ? (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
          <p className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-400">
            <TriangleAlert className="size-3.5" /> {parsed.errors.length} row{parsed.errors.length === 1 ? "" : "s"} skipped
          </p>
          <ul className="mt-1 space-y-0.5 text-muted">
            {parsed.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p> : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!chosen.length || busy} onClick={add}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
          {chosen.length ? `Add ${chosen.length} for review` : "Add for review"}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        {parsed.rows.some((r) => !r.include || !fresh.has(r)) ? (
          <span className="text-xs text-faint">Low-confidence rows, rows without a source and employers already on file start unticked.</span>
        ) : null}
      </div>
    </Modal>
  );
}
