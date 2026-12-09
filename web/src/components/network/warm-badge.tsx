import { Handshake } from "lucide-react";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";
import { warmLabel, warmTitle, type WarmSummary } from "@/lib/network-warm.mjs";

/**
 * "You know someone here" mark for a tracker or follow-up row (personal
 * Network extension). The names are in the tooltip and the accessible name.
 */
export function WarmBadge({ summary, compact = false }: { summary: WarmSummary; compact?: boolean }) {
  const title = warmTitle(summary);
  return (
    <span
      title={title}
      aria-label={`Connection: ${title}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[11px] font-medium",
        summary.current.length
          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
          : "border-sky-500/30 bg-sky-500/5 text-sky-800 dark:text-sky-300",
      )}
    >
      <Handshake aria-hidden="true" className="size-3" />
      {compact ? summary.current.length + summary.past.length : warmLabel(summary)}
    </span>
  );
}

/** The "only rows with a connection" toggle, styled like the list filters next to it. */
export function WarmFilterToggle({ on, count, onChange }: { on: boolean; count: number; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      title="Show only applications at a company where one of your connections (anyone you haven't skipped) works or used to work"
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
        on ? "border-brand/40 bg-brand-soft text-brand-text" : "border-border bg-surface/60 text-muted hover:text-foreground",
      )}
    >
      <Handshake aria-hidden="true" className="size-3.5" />
      Has a connection
      <span className="tabular-nums text-faint">{count}</span>
    </button>
  );
}

const LEVEL: Record<string, { label: string; title: string; tone: "good" | "info" | "muted" }> = {
  close: { label: "close", title: "Close: you follow up with them personally", tone: "good" },
  know: { label: "know them", title: "You've met and talked; no personal follow-up in the first round", tone: "info" },
  contact: { label: "contact", title: "LinkedIn connection only; you haven't met", tone: "muted" },
  unreviewed: { label: "not sorted", title: "LinkedIn connection you haven't sorted yet on the Network page", tone: "muted" },
};

/** How well you know someone, as a small pill (personal Network extension). */
export function ClosenessBadge({ closeness, className }: { closeness: string; className?: string }) {
  const l = LEVEL[closeness] ?? LEVEL.unreviewed;
  return (
    <Badge tone={l.tone} className={className} title={l.title}>
      {l.label}
    </Badge>
  );
}
