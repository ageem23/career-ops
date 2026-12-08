import Link from "next/link";
import { ArrowLeft, FileText, ExternalLink, ChevronDown } from "lucide-react";
import type { Application } from "@/lib/career-ops";
import { Badge } from "@/components/ui/badge";
import { legitimacyTone, parseReport } from "@/lib/format";
import {
  APPLY_LINE,
  applyCtaQuiet,
  applyLineLabel,
  archetypeCaption,
  cleanHeading,
  isLeadSection,
  isVerdictHeading,
  sectionPreview,
  splitSections,
  verdictReason,
} from "@/lib/report-sections.mjs";
import { StatusSelect } from "@/components/status-select";
import { BackLink } from "@/components/back-link";
import { CompanyLogo } from "@/components/company-logo";
import { ScoreMethodology } from "@/components/score-methodology";
import { ScoreLevers } from "@/components/score-levers";
import { PrepPack } from "@/components/prep-pack";
import { GeneratePdfButton } from "@/components/generate-pdf-button";
import { CoverDraftButton } from "@/components/cover-draft-button";
import { ApplyButton } from "@/components/apply-button";
import { MarkPdfReadyButton } from "@/components/mark-pdf-ready-button";
import { DeleteFromTracker } from "@/components/delete-from-tracker";
import { ReportMarkdown } from "@/components/report-markdown";
import { KeywordCoverage } from "@/components/keyword-coverage";
import { CompanyEvidence } from "@/components/company-evidence";
import { companyPresentation } from "@/lib/company-presentation.mjs";
import { cvDiskState } from "@/lib/cv-disk-state.mjs";
import { reportSpendActions } from "@/lib/report-spend-actions.mjs";
import { applyPostingUrl } from "@/lib/posting-url.mjs";
import { PageFrame } from "@/components/page-frame";
import { CLAUDE_DESKTOP_URL } from "@/lib/deep-prompt.mjs";
import { ResearchPanel } from "@/components/research-panel";
import type { ReviewSidecar } from "@/lib/research-server";
import { extractDeepPrompt } from "@/lib/deep-prompt.mjs";
import { CvGateCard } from "@/components/cv-gate-card";
import { OutreachPanel } from "@/components/outreach-panel";
import { ClaudeCodeMenu, type ClaudeCodeItem } from "@/components/claude-code-menu";
import { askPrompt, coverBuildPrompt, salaryPrompt, sourceEditPrompt } from "@/lib/claude-code-handoff.mjs";
import type { Task } from "@/lib/tasks.mjs";
import type { WarmLeads } from "@/lib/network-warm.mjs";
import type { NetworkPerson } from "@/lib/network-view.mjs";
import { addNetworkCheck } from "@/lib/network-research.mjs";
import type { CvGateState } from "@/lib/cv-gate-server";

// Progressive disclosure of the report. Current oferta.md writes letter F as
// Interview Plan (STAR+R), not a verdict — never promote by letter (#3416).
// The score + 4.0 apply line + legitimacy live in one Peak-End callout (#4203).
// Block B (CV Match) stays open; everything else, including Role Summary and
// STAR+R, is collapsed (#4205). Machine artifacts stay in the Technical tier.

function isMachine(heading: string): boolean {
  return /machine summary|submitted|submit[-\s]?log/i.test(heading);
}

export function ReportView({
  id,
  app,
  report,
  file = null,
  canDelete = false,
  pdfFileReady = false,
  trackerMarkedPdf = false,
  coverReady = false,
  backHref = "/pipeline",
  applyHref,
  reportNum = null,
  deepResearchUrl = "",
  research = null,
  cvGate = null,
  contactoPrompt = "",
  tasks = [],
  networkLeads = null,
  contacts = [],
  today = "",
  claudeCwd = "",
  coverRunLog = null,
}: {
  id: string;
  app: Application | null;
  report: string | null;
  /** kept in the props contract (the page passes it) but no longer surfaced —
   *  the raw .md filename is a dev artifact, not header content. */
  file?: string | null;
  canDelete?: boolean;
  /** A tailored CV file is on disk (index or a matching cv-* name). Not the tracker mark. */
  pdfFileReady?: boolean;
  /** The tracker cell has a PDF mark. That mark can exist with no file. */
  trackerMarkedPdf?: boolean;
  /** A tailored cover letter for THIS application exists in output/ (resolved by
   *  the page, see resolveTailoredCover). The page drafts letters through the
   *  cover run but does not render them, so this link only finds CLI PDFs. */
  coverReady?: boolean;
  backHref?: string;
  applyHref?: string;
  reportNum?: number | null;
  /** config/profile.yml deep_research.claude_url; "" opens a prefilled claude.ai chat. */
  deepResearchUrl?: string;
  /** Filed deep research and its review (research-server.ts researchContext). */
  research?: { rel: string | null; text: string | null; review: ReviewSidecar | null } | null;
  /** A tailored CV the content gates refused, awaiting the candidate's call (cv-gate-server.ts). */
  cvGate?: CvGateState | null;
  /** The contacto research prompt, once the application has gone out (contacto-prompt-server.ts). */
  contactoPrompt?: string;
  /** Project folder an interactive Claude Code session opens in (claude-code-handoff.mjs). */
  claudeCwd?: string;
  /** The newest saved web cover draft for this application, as the handoff prompt names it (cover-run-log.mjs). */
  coverRunLog?: string | null;
  /** This application's rows in data/tasks.md. */
  tasks?: Task[];
  /** People you know at this company (personal Network extension, network-server.ts). */
  networkLeads?: WarmLeads | null;
  /** Close/know-them contacts whose history the Claude prompts also research (network-server.ts contactsForCheck). */
  contacts?: NetworkPerson[];
  /** Local YYYY-MM-DD, for due-date badges. */
  today?: string;
}) {
  const meta = report ? parseReport(report) : null;
  const field = (label: string) => meta?.fields.find((f) => f.label === label)?.value;
  const score = app?.score || field("Score");
  const date = app?.date || field("Date");
  const archetype = archetypeCaption(field("Archetype"));
  const url = field("URL");
  const decision = field("Decision");
  const line = applyLineLabel(score ?? "", meta?.legitimacy);
  const recommended = line === "Recommended";
  const quietApply = applyCtaQuiet({ score, legitimacy: meta?.legitimacy });
  const applyUrl = applyPostingUrl(url, app?.url, app?.applyLink) || undefined;
  const disk = cvDiskState({ onDisk: pdfFileReady, trackerMarked: trackerMarkedPdf });
  const spend = reportSpendActions(Boolean(report));
  const company = app ? companyPresentation(app) : null;
  const companyName = company?.label ?? app?.company ?? meta?.title ?? id;
  // The report's Deep Research Prompt, plus the "where have my contacts worked" task (personal Network extension).
  const deepPrompt = addNetworkCheck(extractDeepPrompt(report), contacts, app?.company || meta?.title || "");
  // Jobs the web workers cannot write for: a tracker note, cv.md / article-digest.md.
  const handoffApp = {
    n: id,
    company: companyName,
    role: app?.role ?? "",
    reportFile: file ? `reports/${file}` : null,
    trackerRow: app?.n ?? null,
  };
  const claudeItems: ClaudeCodeItem[] = [
    ...(app && report
      ? [{ label: "Build cover letter", hint: "Run cover mode for this application: questions, draft, then the PDF", prompt: coverBuildPrompt({ ...handoffApp, runLog: coverRunLog }) }]
      : []),
    ...(app
      ? [{ label: "Salary expectations", hint: "Recommend an answer, then record it in the tracker notes", prompt: salaryPrompt({ ...handoffApp, trackerRow: app.n }) }]
      : []),
    { label: "Change CV or article content", hint: "Edit cv.md or article-digest.md for every future CV", prompt: sourceEditPrompt(handoffApp) },
    { label: "Ask about this application", hint: "Open-ended question with the report and tracker row loaded", prompt: askPrompt(handoffApp) },
  ];
  const outreachPanel = app && (contactoPrompt || tasks.length > 0 || networkLeads) && (
    <OutreachPanel n={id} prompt={contactoPrompt} tasks={tasks} today={today} leads={networkLeads} company={app.company} contacts={contacts} />
  );

  return (
    <PageFrame className="max-w-3xl xl:max-w-5xl 2xl:max-w-[1600px]">
      <BackLink
        href={backHref}
        className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-brand-text print:hidden"
      >
        <ArrowLeft className="size-4" /> Pipeline
      </BackLink>

      <header className="mt-5">
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-faint">#{id}</p>
        <div className="mt-2 flex items-center gap-3">
          <CompanyLogo name={company?.logoName ?? meta?.title ?? `Report #${id}`} size={40} />
          <h1 className="font-display text-3xl tracking-tight text-landing">
            {company?.label ?? meta?.title ?? `Report #${id}`}
          </h1>
        </div>
        {app?.role && <p className="mt-1 text-muted">{app.role}</p>}
        {meta?.fields.find((field) => field.label === "Evaluation scope") && (
          <p className="mt-2 text-xs text-muted">{meta.fields.find((field) => field.label === "Evaluation scope")?.value}</p>
        )}

        {(archetype || date || applyUrl) && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            {archetype && <span className="max-w-full truncate">{archetype}</span>}
            {date && <span className="tabular-nums text-faint">{date}</span>}
            {applyUrl && (
              <a
                href={applyUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center gap-1 text-brand-text hover:underline max-sm:min-h-[44px]"
              >
                posting <ExternalLink className="size-3" />
              </a>
            )}
          </div>
        )}
      </header>

      {report ? (
        <>
          {(() => {
            const { intro, sections } = splitSections(meta?.body ?? report);
            const verdictSection = sections.find((s) => isVerdictHeading(s.heading));
            const rest = sections.filter((s) => s !== verdictSection);
            const machine = rest.filter((s) => isMachine(s.heading));
            const mainSections = rest.filter((s) => !isMachine(s.heading));
            const reason = verdictReason({
              report,
              intro,
              verdictContent: verdictSection?.content,
            });
            const verdictClass = recommended
              ? "border-brand/25 bg-brand-soft/50"
              : "border-border bg-surface/50";
            const callout = (
              <div className={`rounded-2xl border px-5 py-5 ${verdictClass}`}>
                <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-faint">Verdict</p>
                <div className="mt-2 flex flex-wrap items-end gap-x-3 gap-y-1">
                  {score ? (
                    <p className="font-display text-4xl tabular-nums tracking-tight text-landing">{score}</p>
                  ) : (
                    <p className="text-sm text-muted">No score on this report.</p>
                  )}
                  <p className="pb-1 text-xs text-muted">Apply line is {APPLY_LINE.toFixed(1)}</p>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {line && <Badge tone={recommended ? "good" : line === "Below the apply line" ? "muted" : "warn"}>{line}</Badge>}
                  {decision && <Badge tone="info">{decision}</Badge>}
                  {meta?.legitimacy && <Badge tone={legitimacyTone(meta.legitimacy)}>{meta.legitimacy}</Badge>}
                </div>
                {reason && <p className="mt-4 text-[15px] font-medium leading-relaxed text-foreground">{reason}</p>}
              </div>
            );
            const actions = (
              <div className="mt-4 flex flex-wrap items-center gap-2.5 print:hidden">
                {app && <StatusSelect n={id} current={app.status} />}
                {spend.generateCv && (
                  <GeneratePdfButton n={id} company={app?.company || meta?.title || id} onDisk={disk.exists} gatePending={!!cvGate} />
                )}
                {app && report && <CoverDraftButton n={id} company={companyName} />}
                {spend.checklist && applyHref && (
                  <Link
                    href={applyHref}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand-text max-sm:min-h-[44px]"
                  >
                    Apply checklist
                  </Link>
                )}
                <MarkPdfReadyButton reportNum={reportNum} ready={disk.exists} trackerMarked={trackerMarkedPdf} />
                <ApplyButton n={id} url={applyUrl} company={companyName} pdfReady={disk.exists} quiet={quietApply} />
                <ClaudeCodeMenu cwd={claudeCwd} items={claudeItems} />
                {coverReady && (
                  <a
                    href={`/api/cover-pdf?application=${encodeURIComponent(id)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400 max-sm:min-h-[44px]"
                  >
                    <FileText className="size-3.5" /> View cover
                  </a>
                )}
                {disk.note && <p className="basis-full text-sm text-muted">{disk.note}</p>}
              </div>
            );
            const gateCard = cvGate && (
              <div className="print:hidden">
                <CvGateCard n={id} company={app?.company || meta?.title || id} error={cvGate.error} rows={cvGate.rows} />
              </div>
            );
            const researchPanel = (deepPrompt || research?.text != null) && (
              <ResearchPanel
                n={id}
                company={companyName}
                currentScore={score ?? ""}
                researchRel={research?.rel ?? null}
                research={research?.text ?? null}
                review={research?.review ?? null}
                prompt={deepPrompt}
                contacts={contacts}
                // Desktop app by default, like Outreach; deep_research.claude_url in profile.yml overrides it.
                claudeUrl={deepResearchUrl || CLAUDE_DESKTOP_URL}
              />
            );
            if (sections.length === 0) {
              return (
                <div className="mt-8 max-w-4xl">
                  {callout}
                  {actions}
                  {gateCard}
                  {outreachPanel}
                  {app && canDelete && (
                    <div className="mt-8 border-t border-border pt-4 print:hidden">
                      <DeleteFromTracker n={id} />
                    </div>
                  )}
                  <ScoreLevers report={report} />
                  {researchPanel}
                  <article className="report-prose mt-6">
                    <ReportMarkdown>{meta?.body ?? report}</ReportMarkdown>
                  </article>
                </div>
              );
            }
            return (
              <div className="mt-8 max-w-4xl">
                {callout}
                {actions}
                {gateCard}
                {outreachPanel}
                {app && canDelete && (
                  <div className="mt-8 border-t border-border pt-4 print:hidden">
                    <DeleteFromTracker n={id} />
                  </div>
                )}
                <ScoreLevers report={report} />
                {researchPanel}

                {mainSections.map((s, i) => {
                  const expanded = isLeadSection(s);
                  if (expanded) {
                    return (
                      <article key={i} className="report-prose mt-6">
                        <h2>{cleanHeading(s.heading)}</h2>
                        <ReportMarkdown>{s.content}</ReportMarkdown>
                      </article>
                    );
                  }
                  return (
                    <details key={i} className="group mt-3 overflow-hidden rounded-xl border border-border bg-surface/30">
                      <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 px-4 py-3 transition-colors hover:bg-surface-hover">
                        <span className="text-sm font-medium">{cleanHeading(s.heading)}</span>
                        <span className="hidden truncate text-xs text-faint sm:inline print:hidden">{sectionPreview(s.content)}</span>
                        <ChevronDown className="ml-auto size-4 shrink-0 text-faint transition-transform group-open:rotate-180 print:hidden" />
                      </summary>
                      <div className="report-prose border-t border-border px-4 py-3">
                        <ReportMarkdown>{s.content}</ReportMarkdown>
                      </div>
                    </details>
                  );
                })}
                <PrepPack report={report} company={companyName} />

                {machine.length > 0 && (
                  <div className="print:hidden">
                    <div className="mt-6 flex items-center gap-3 text-[11px] uppercase tracking-[0.14em] text-faint">
                      <span className="h-px flex-1 bg-border" />
                      Technical details · for developers
                      <span className="h-px flex-1 bg-border" />
                    </div>
                    {machine.map((s, i) => (
                      <details key={i} className="group mt-2 overflow-hidden rounded-xl border border-border/60 bg-surface/20">
                        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 px-4 py-3 font-mono text-xs text-muted transition-colors hover:bg-surface-hover">
                          {cleanHeading(s.heading)}
                          <ChevronDown className="ml-auto size-4 shrink-0 text-faint transition-transform group-open:rotate-180" />
                        </summary>
                        <div className="report-prose border-t border-border/60 px-4 py-3">
                          <ReportMarkdown>{s.content}</ReportMarkdown>
                        </div>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}
          {/* After the report body: the reader has just decided whether the
              offer is worth applying to, and this answers the next question —
              whether the CV they would send reads as a match for it. */}
          <KeywordCoverage reportId={id} />
          {/* Then the company itself. Only with a tracker row: the card is keyed
              on a company name, and a report with no row has none to look up —
              guessing one from the report would surface another company's
              history. */}
          {app?.company && <CompanyEvidence company={app.company} />}
          <div className="print:hidden">
            <ScoreMethodology />
          </div>
        </>
      ) : (
        <div className="mt-8 rounded-2xl border border-dashed border-border bg-surface/30 p-5 text-sm text-muted">
          <p>{spend.explanation}</p>
          {app && (
            <div className="mt-4 print:hidden">
              <StatusSelect n={id} current={app.status} />
            </div>
          )}
          {outreachPanel}
          {app && canDelete && (
            <div className="mt-8 border-t border-border pt-4 print:hidden">
              <DeleteFromTracker n={id} />
            </div>
          )}
        </div>
      )}
    </PageFrame>
  );
}
