"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ExternalLink, Loader2, UserRoundCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { profileHref } from "@/lib/network-view.mjs";
import { hitYears, type WarmHit, type WarmLeads } from "@/lib/network-warm.mjs";
import { errorOf, networkAction } from "@/components/network/network-api";

function LeadRow({ hit, current, today }: { hit: WarmHit; current: boolean; today: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const href = profileHref(hit.linkedin);
  const role = [hit.title, hitYears(hit, current)].filter(Boolean).join(" · ");
  const contactedToday = hit.last_contacted === today;

  async function markContacted() {
    setBusy(true);
    setError("");
    const r = await networkAction({ action: "contacted", urls: [hit.linkedin || hit.key] });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r, "Could not save the date."));
    router.refresh();
  }

  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 rounded-md border border-border px-3 py-2">
      <div className="min-w-0 flex-1 text-sm">
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground hover:text-brand-text">
            {hit.name} <ExternalLink className="size-3 shrink-0 text-faint" />
          </a>
        ) : (
          <span className="font-medium text-foreground">{hit.name}</span>
        )}
        <Badge tone={hit.closeness === "close" ? "good" : "info"} className="ml-2 align-middle">
          {hit.closeness === "close" ? "close" : "know them"}
        </Badge>
        {role ? <span className="mt-0.5 block text-xs text-muted">{role}{hit.match !== "exact" ? ` · listed as “${hit.company}”` : ""}</span> : null}
        {hit.notes ? <span className="mt-0.5 block text-xs text-muted">Your note: {hit.notes}</span> : null}
        <span className="mt-0.5 block text-xs text-faint">{hit.last_contacted ? `Last contacted ${hit.last_contacted}` : "Never contacted"}</span>
        {error ? <span role="alert" className="mt-0.5 block text-xs text-red-700 dark:text-red-400">{error}</span> : null}
      </div>
      {contactedToday ? (
        <span className="inline-flex items-center gap-1 py-1.5 text-xs text-muted">
          <Check className="size-3.5" /> Contacted today
        </span>
      ) : (
        <Button variant="outline" size="sm" disabled={busy} onClick={markContacted}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <UserRoundCheck className="size-3.5" />}
          Mark contacted today
        </Button>
      )}
    </li>
  );
}

/**
 * People you know at this company (personal Network extension): who works
 * there now (ask for a referral) and who worked there before (ask for an
 * intro). Only close/know-them people with confirmed employers are listed.
 */
export function NetworkLeads({ leads, company, today, inPrompt }: { leads: WarmLeads; company: string; today: string; inPrompt: boolean }) {
  return (
    <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-3">
      <h3 className="text-sm font-medium text-foreground">People you know at {company}</h3>
      <p className="mt-0.5 text-xs text-muted">
        {inPrompt
          ? "The contacto prompt below names them, so Claude drafts these asks before any cold message."
          : "A referral counts most before you apply. The contacto prompt appears here once the application has gone out."}{" "}
        <Link href="/network" className="text-brand-text hover:underline">
          Network
        </Link>
      </p>
      {leads.current.length ? (
        <section className="mt-3">
          <h4 className="text-xs font-medium uppercase tracking-wide text-faint">Works there now: ask for a referral</h4>
          <ul className="mt-1.5 space-y-1.5">
            {leads.current.map((h) => (
              <LeadRow key={h.key} hit={h} current today={today} />
            ))}
          </ul>
        </section>
      ) : null}
      {leads.past.length ? (
        <section className="mt-3">
          <h4 className="text-xs font-medium uppercase tracking-wide text-faint">Worked there before: ask who they still know</h4>
          <ul className="mt-1.5 space-y-1.5">
            {leads.past.map((h) => (
              <LeadRow key={h.key} hit={h} current={false} today={today} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
