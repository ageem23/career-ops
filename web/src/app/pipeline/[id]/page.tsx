import { notFound } from "next/navigation";
import path from "node:path";
import { careerOpsRoot, readReport, findApplication, trackerCanDelete } from "@/lib/career-ops";
import { resolveTailoredCover } from "@/lib/apply/cover";
import { ReportView } from "@/components/report-view";
import { pipelineQuery } from "@/lib/pipeline-navigation.mjs";
import { reportNumberFor } from "@/lib/apply-checklist.mjs";
import { readCvDiskState } from "@/lib/read-cv-disk";
import { parseReport } from "@/lib/format";
import { missingTrackedJob } from "@/lib/job-route.mjs";
import { readDeepResearchUrl } from "@/lib/deep-prompt-server";
import { researchContext } from "@/lib/research-server";
import { cvGateState } from "@/lib/cv-gate-server";
import { contactoPromptFor } from "@/lib/contacto-prompt-server";
import { contactsForCheck, networkLeadsFor } from "@/lib/network-server";
import { addWarmLeads } from "@/lib/network-warm.mjs";
import { addNetworkCheck } from "@/lib/network-research.mjs";
import { tasksForApp } from "@/lib/tasks-server";
import { localISODate } from "@/lib/followups";
import { applyPostingUrl } from "@/lib/posting-url.mjs";
import { applicationMetadata } from "@/lib/tab-title-server";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { findLatestCoverRun, promptPath } from "@/lib/cover-run-log.mjs";

export const dynamic = "force-dynamic";

export function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return applicationMetadata(params);
}

export default async function ReportPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = pipelineQuery(await searchParams);
  const app = findApplication(id);
  const report = readReport(id);
  if (missingTrackedJob({ hasApplication: !!app, hasReport: !!report })) notFound();
  // Resolved here rather than in the component so the link is only rendered when
  // THIS application's cover is actually on disk. `id` is passed as the
  // application number, never as a company: a report with no tracker row has no
  // identity to match on, and guessing one from the id would surface another
  // offer's cover.
  const coverReady = (await resolveTailoredCover(app?.company, id)) !== null;
  // Same name the View link puts in ?company=, so a slug match here is the file that link would open.
  const companyName = app?.company || parseReport(report?.content ?? "").title || "";
  const reportNum = reportNumberFor(id, app, report?.file ?? null);
  const disk = await readCvDiskState(id, companyName, (app?.pdf ?? "").includes("✅"), reportNum);
  const pdfFileReady = disk.exists;
  const research = researchContext(id);
  const claudeCwd = resolveCodeRoot(process.cwd(), process.env);
  // The newest web cover draft for this application, for the Claude Code
  // menu's "Build cover letter" (read from the saved run log, not pasted).
  const coverRun = app && report ? findLatestCoverRun(path.join(careerOpsRoot(), ".career-ops-web", "runs"), id) : null;
  // Same resolution as the report page's "posting" link (a tracker URL cell can be a markdown link).
  const postingUrl =
    applyPostingUrl(parseReport(report?.content ?? "").fields.find((f) => f.label === "URL")?.value, app?.url, app?.applyLink) || "";
  // People you know there (personal Network extension): shown in the Outreach
  // card, and named in the contacto prompt so Claude drafts the referral or intro ask.
  const networkLeads = app ? await networkLeadsFor(app.company) : null;
  // Your close/know-them contacts: both Claude prompts also ask where they have
  // worked, and a pasted reply's employers can be added for review.
  const contacts = await contactsForCheck();
  return (
    <ReportView
      id={id}
      app={app}
      report={report?.content ?? null}
      file={report?.file ?? null}
      canDelete={trackerCanDelete()}
      pdfFileReady={pdfFileReady}
      trackerMarkedPdf={(app?.pdf ?? "").includes("✅")}
      coverReady={coverReady}
      backHref={`/pipeline${query ? `?${query}` : ""}`}
      applyHref={`/pipeline/${encodeURIComponent(id)}/apply${query ? `?${query}` : ""}`}
      reportNum={reportNum}
      deepResearchUrl={readDeepResearchUrl()}
      research={{ rel: research.researchRel, text: research.research, review: research.review }}
      cvGate={report ? cvGateState(id) : null}
      contactoPrompt={addNetworkCheck(
        addWarmLeads(contactoPromptFor(app, postingUrl), networkLeads, app?.company ?? ""),
        contacts.people,
        app?.company ?? "",
      )}
      networkLeads={networkLeads}
      contacts={contacts.people}
      tasks={app ? tasksForApp(app.n) : []}
      today={localISODate()}
      claudeCwd={claudeCwd}
      coverRunLog={coverRun ? promptPath(claudeCwd, coverRun.file) : null}
    />
  );
}
