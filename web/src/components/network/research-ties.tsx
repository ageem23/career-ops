import { ExternalLink, Handshake } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { profileHref } from "@/lib/network-view.mjs";
import { hitYears, type WarmHit } from "@/lib/network-warm.mjs";
import type { ResearchTies } from "@/lib/network-server";

function Person({ name, linkedin, closeness, detail }: { name: string; linkedin: string; closeness: string; detail: string }) {
  const href = profileHref(linkedin);
  return (
    <li className="text-sm">
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground hover:text-brand-text">
          {name} <ExternalLink className="size-3 shrink-0 text-faint" />
        </a>
      ) : (
        <span className="font-medium text-foreground">{name}</span>
      )}
      <Badge tone={closeness === "close" ? "good" : "info"} className="ml-2 align-middle">
        {closeness === "close" ? "close" : "know them"}
      </Badge>
      {detail ? <span className="ml-2 text-xs text-muted">{detail}</span> : null}
    </li>
  );
}

const hitDetail = (h: WarmHit, current: boolean) =>
  [current ? "works there now" : "worked there", h.title, hitYears(h, current)].filter(Boolean).join(" · ");

/**
 * The Deep Research card's network check (personal extension): who you know
 * at the companies the research ties to this one, and which of your contacts
 * it names. Computed locally from your network after the research is filed.
 */
export function ResearchTiesBlock({ ties, company }: { ties: ResearchTies; company: string }) {
  const found = ties.related.length > 0 || ties.named.length > 0;
  return (
    <div className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/5 px-4 py-3" aria-labelledby="research-ties-heading">
      <h3 id="research-ties-heading" className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Handshake aria-hidden="true" className="size-4 text-sky-700 dark:text-sky-400" />
        Your network in this research
      </h3>

      {ties.related.map(({ company: c, leads }) => (
        <section key={c.name} className="mt-2">
          <p className="text-xs text-muted">
            At <span className="font-medium text-foreground">{c.name}</span>
            {c.relation ? ` (${c.relation})` : ""}
          </p>
          <ul className="mt-1 space-y-1">
            {leads.current.map((h) => (
              <Person key={`n-${h.key}`} name={h.name} linkedin={h.linkedin} closeness={h.closeness} detail={hitDetail(h, true)} />
            ))}
            {leads.past.map((h) => (
              <Person key={`p-${h.key}-${h.start}`} name={h.name} linkedin={h.linkedin} closeness={h.closeness} detail={hitDetail(h, false)} />
            ))}
          </ul>
        </section>
      ))}

      {ties.named.length > 0 && (
        <section className="mt-2">
          <p className="text-xs text-muted">Named in the research (check it’s the same person)</p>
          <ul className="mt-1 space-y-1">
            {ties.named.map((n) => (
              <Person key={n.key} name={n.name} linkedin={n.linkedin} closeness={n.closeness} detail={n.now} />
            ))}
          </ul>
        </section>
      )}

      {!found && (
        <p className="mt-1 text-xs text-muted">
          {ties.checkedRelated
            ? `None of your close or know-them contacts work at the companies this research ties to ${company}, and none are named in it.`
            : "None of your close or know-them contacts are named in this research."}
        </p>
      )}
      <p className="mt-2 text-xs text-faint">
        {ties.checkedRelated
          ? `Checked on this machine against the parent, acquisitions and former names the review found. People at ${company} itself are in the Outreach card.`
          : "Run the review to also check the companies the research ties to this one (parent, acquisitions, former names). People at this company itself are in the Outreach card."}
      </p>
    </div>
  );
}
