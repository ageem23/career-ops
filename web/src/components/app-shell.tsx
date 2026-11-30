"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { CoMark } from "@/components/co-mark";
import { AssistantConsole } from "@/components/assistant-console";
import { MobileNav } from "@/components/mobile-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { BackToTop } from "@/components/back-to-top";
import { CommandPalette } from "@/components/command-palette";
import { JobsProvider } from "@/components/jobs/job-store";
import { PipelineProvider } from "@/components/pipeline/pipeline-provider";
import { ApplyProvider } from "@/components/apply/apply-provider";
import { ExploreProvider } from "@/components/explore/explore-provider";
import { FirstScoreView } from "@/components/explore/first-score-view";
import { BetaBanner } from "@/components/beta/beta-banner";
import { WorkerPills } from "@/components/jobs/worker-pills";
import { UsageMeter } from "@/components/usage-meter";
import { instrumentSerif } from "@/lib/fonts";
import { visibleNavItems, isActivePath } from "@/lib/nav-items";
import { claudeCodeLinks } from "@/lib/claude-code-handoff.mjs";
import { ClaudeCwdProvider } from "@/components/claude-cwd";
import { SquareTerminal } from "lucide-react";
import { useHandoff } from "@/lib/use-handoff-cli";
import { HandoffStatusLine } from "@/components/claude-code-menu";

const ASK_CLASS = "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-muted transition-colors hover:bg-surface-hover hover:text-foreground";

/** Sidebar shortcut to a plain interactive session of the Config page's CLI. */
function AskLink({ claudeCwd }: { claudeCwd: string }) {
  const handoff = useHandoff();
  if (handoff.kind === "cli") {
    const pending = handoff.status.phase === "pending";
    return (
      <div>
        <button
          type="button"
          onClick={() => handoff.launch()}
          disabled={pending}
          aria-busy={pending}
          title={`Open an interactive ${handoff.name} session in the career-ops folder, in a new terminal`}
          className={`${ASK_CLASS} w-full text-left disabled:opacity-60`}
        >
          <SquareTerminal className="size-4" /> Ask {handoff.name}
        </button>
        <HandoffStatusLine status={handoff.status} className="px-2.5 pt-1" />
      </div>
    );
  }
  return (
    <a
      href={claudeCodeLinks({ cwd: claudeCwd }).terminal}
      title="Open an interactive Claude Code session in the career-ops folder"
      className={ASK_CLASS}
    >
      <SquareTerminal className="size-4" /> Ask Claude Code
    </a>
  );
}

export function AppShell({ children, followupsEnabled, claudeCwd = "" }: { children: React.ReactNode; followupsEnabled: boolean; claudeCwd?: string }) {
  const pathname = usePathname();
  return (
    <ClaudeCwdProvider cwd={claudeCwd}>
    <JobsProvider>
      <PipelineProvider>
      <ApplyProvider>
      <ExploreProvider>
      <a
        href="#main-content"
        className="sr-only rounded-md bg-brand text-sm font-medium text-brand-foreground focus:not-sr-only focus:fixed focus:px-3 focus:py-2 focus:left-3 focus:top-3 focus:z-[100] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
      >
        Skip to content
      </a>
      <MobileNav followupsEnabled={followupsEnabled} />
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden print:hidden h-screen w-60 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface/30 p-4 md:flex">
          <Link href="/" className="mb-8 flex items-center gap-2.5 px-1">
            <CoMark size={32} />
            <span className={`${instrumentSerif.className} relative -top-px text-2xl font-normal tracking-tight text-landing`}>
              career-ops
            </span>
          </Link>
          <CommandPalette followupsEnabled={followupsEnabled} />
          <nav className="flex flex-col gap-1">
            {visibleNavItems(followupsEnabled).map(({ href, label, icon: Icon, chip }) => {
              const active = isActivePath(href, pathname);
              return (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                    active
                      ? "bg-brand-soft text-brand-text"
                      : "text-muted hover:bg-surface-hover hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  {label}
                  {chip && (
                    <span className="ml-auto rounded-full border border-brand/30 bg-brand-soft px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-brand-text">
                      {chip}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <WorkerPills />

          <div className="mt-auto space-y-3 pb-16 pt-4 md-tall:pb-40">
            {claudeCwd && <AskLink claudeCwd={claudeCwd} />}
            <UsageMeter />
            <ThemeToggle showLabel />
          </div>
        </aside>
        <main id="main-content" tabIndex={-1} className="flex-1 overflow-x-hidden focus:outline-none">{children}</main>
        <div className="print:hidden">
          <AssistantConsole claudeCwd={claudeCwd} />
          <BackToTop />
          <FirstScoreView />
          <BetaBanner />
        </div>
      </div>
      </ExploreProvider>
      </ApplyProvider>
      </PipelineProvider>
    </JobsProvider>
    </ClaudeCwdProvider>
  );
}
