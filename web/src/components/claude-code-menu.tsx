"use client";

import { ChevronDown, SquareTerminal } from "lucide-react";
import { claudeCodeLinks } from "@/lib/claude-code-handoff.mjs";
import { handoffNote } from "@/lib/cli-handoff-client.mjs";
import { useHandoff, type HandoffStatus } from "@/lib/use-handoff-cli";
import { cn } from "@/lib/cn";

export type ClaudeCodeItem = {
  label: string;
  /** One line under the label: what the session will do. */
  hint: string;
  prompt: string;
};

const PILL =
  "inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]";

/**
 * The result of a terminal handoff, read out politely. The live region is
 * always rendered so the first message is announced too; it takes no space
 * while empty.
 */
export function HandoffStatusLine({ status, className }: { status: HandoffStatus; className?: string }) {
  return (
    <div role="status" aria-live="polite">
      {status.phase !== "idle" && (
        <p className={cn("text-xs", status.phase === "error" ? "text-amber-800 dark:text-amber-400" : "text-muted", className)}>
          {status.text}
        </p>
      )}
    </div>
  );
}

/**
 * Hands a task to an interactive session in the project folder. With Claude
 * Code (or no CLI chosen on the Config page) the main link opens the terminal
 * CLI with the prompt typed in, and "Desktop" opens the Code tab of the Claude
 * desktop app instead. With another CLI the local server saves the prompt to a
 * file and opens a terminal running that CLI (/api/cli-handoff). For jobs the
 * web workers cannot do because of their write scope.
 */
export function ClaudeCodeMenu({ cwd, items, label = "Claude Code" }: { cwd: string; items: ClaudeCodeItem[]; label?: string }) {
  const handoff = useHandoff();
  if (!cwd || items.length === 0) return null;
  if (handoff.kind === "cli") {
    const pending = handoff.status.phase === "pending";
    return (
      <details className="group relative print:hidden">
        <summary className={`${PILL} cursor-pointer list-none`} title={`Continue in an interactive ${handoff.name} session`}>
          <SquareTerminal className="size-3.5" /> {handoff.name}
          <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
        </summary>
        <div className="absolute left-0 z-20 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-1.5 shadow-lg">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={pending}
              aria-busy={pending}
              onClick={() => handoff.launch(item.prompt, item.label)}
              className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-surface-hover disabled:opacity-60"
            >
              <span className="block text-sm font-medium text-foreground">{item.label}</span>
              <span className="block text-xs text-muted">{item.hint}</span>
            </button>
          ))}
          <HandoffStatusLine status={handoff.status} className="px-2.5 pt-1.5" />
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] leading-snug text-faint">{handoffNote(handoff)}</p>
        </div>
      </details>
    );
  }
  return (
    <details className="group relative print:hidden">
      <summary className={`${PILL} cursor-pointer list-none`} title="Continue in an interactive Claude Code session">
        <SquareTerminal className="size-3.5" /> {label}
        <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute left-0 z-20 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-1.5 shadow-lg">
        {items.map((item) => {
          const links = claudeCodeLinks({ cwd, prompt: item.prompt });
          return (
            <div key={item.label} className="flex items-start gap-2 rounded-lg px-2.5 py-2 hover:bg-surface-hover">
              <a href={links.terminal} className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">{item.label}</span>
                <span className="block text-xs text-muted">{item.hint}</span>
              </a>
              <a
                href={links.desktop}
                title="Open in the Claude desktop app instead (it asks you to confirm the folder)"
                className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-faint hover:border-brand/40 hover:text-brand-text"
              >
                Desktop
              </a>
            </div>
          );
        })}
        <p className="px-2.5 pb-1 pt-1.5 text-[11px] leading-snug text-faint">
          Opens a terminal with the prompt typed in. Nothing runs until you press Enter.
        </p>
      </div>
    </details>
  );
}
