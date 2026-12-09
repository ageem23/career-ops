"use client";

import { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ClipboardPaste, ExternalLink, Loader2, RefreshCw, Search, Sparkles, UserX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  CLOSENESS_FILTERS,
  CLOSENESS_OPTIONS,
  CONTACT_FILTERS,
  HISTORY_FILTERS,
  SORTS,
  closenessLabel,
  filterCounts,
  filterPeople,
  historyLabel,
  readFailed,
  historyTone,
  profileHref,
  selectRange,
  sortPeople,
  triageQueue,
  type NetworkPerson,
} from "@/lib/network-view.mjs";
import { errorOf, fetchPeople, networkAction, personId } from "@/components/network/network-api";
import { PersonPanel } from "@/components/network/person-panel";
import { TriageDialog } from "@/components/network/triage-dialog";
import { HistoryPromptActions, ResearchReplyDialog } from "@/components/network/research-reply";

const CHIP = "rounded-full border px-3 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]";
const ON = `${CHIP} border-brand/40 bg-brand-soft text-brand-text`;
const OFF = `${CHIP} border-border text-muted hover:border-brand/40 hover:text-brand-text`;
const PAGE = 150;

/** Your LinkedIn connections as referral paths: closeness, employer history, notes. */
export function NetworkView({
  initialPeople,
  initialError,
  exportFile,
  claudeUrl,
}: {
  initialPeople: NetworkPerson[];
  initialError: string;
  exportFile: { exists: boolean; modified: string };
  claudeUrl: string;
}) {
  const [people, setPeople] = useState(initialPeople);
  const [closeness, setCloseness] = useState(initialPeople.some((p) => p.closeness === "close") ? "close" : "active");
  const [history, setHistory] = useState("any");
  const [contact, setContact] = useState("any");
  const [sort, setSort] = useState("name");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [triage, setTriage] = useState<NetworkPerson[] | null>(null);
  const [busy, setBusy] = useState("");
  // The reply dialog, and the person whose panel to reopen after it (it closes while you paste).
  const [pasting, setPasting] = useState<{ returnTo: string | null } | null>(null);
  const [message, setMessage] = useState(initialError);

  const counts = useMemo(() => filterCounts(people, closeness), [people, closeness]);
  const shown = useMemo(
    () => sortPeople(filterPeople(people, { closeness, history, contact, query }), sort, dir),
    [people, closeness, history, contact, query, sort, dir],
  );

  function sortBy(value: string) {
    if (value === sort) setDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSort(value);
      setDir((SORTS.find((s) => s.value === value)?.firstDir as "asc" | "desc") ?? "asc");
    }
  }

  const sortHeader = (value: string, label: string) => {
    const active = sort === value;
    return (
      <th key={value} className="px-3 py-2" aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => sortBy(value)} className={cn("inline-flex items-center gap-1 uppercase tracking-[0.12em] hover:text-brand-text", active && "text-brand-text")}>
          {label}
          {active ? dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
        </button>
      </th>
    );
  };
  const unreviewed = useMemo(() => triageQueue(people), [people]);
  const open = openKey ? people.find((p) => p.key === openKey) ?? null : null;

  async function reload() {
    const fresh = await fetchPeople();
    if (fresh) setPeople(fresh);
    else setMessage("Could not reload your network.");
  }

  async function runImport() {
    setBusy("import");
    setMessage("");
    const r = await networkAction({ action: "import" });
    if (r.ok) {
      const b = r.body as Record<string, number>;
      setMessage(`Imported ${b.total} connections: ${b.added} new, ${b.updated} updated, ${b.moved} changed employer, ${b.missing} no longer in the export.`);
      await reload();
    } else setMessage(errorOf(r, "Import failed. Nothing was changed."));
    setBusy("");
  }

  async function bulkContacted() {
    const targets = people.filter((p) => selected.has(p.key));
    if (!targets.length) return;
    setBusy("bulk");
    setMessage("");
    const r = await networkAction({ action: "contacted", urls: targets.map(personId) });
    if (r.ok) {
      setSelected(new Set());
      await reload();
    } else setMessage(errorOf(r, "Could not mark those people contacted."));
    setBusy("");
  }

  async function bulkSet(level: string) {
    const targets = people.filter((p) => selected.has(p.key));
    if (!targets.length) return;
    setBusy("bulk");
    setMessage("");
    const r = await networkAction({ action: "set", urls: targets.map(personId), closeness: level });
    if (r.ok) {
      setSelected(new Set());
      await reload();
    } else setMessage(errorOf(r, "Could not update those people."));
    setBusy("");
  }

  // The last box clicked: a Shift-click selects (or clears) every shown row between it and the new one.
  const anchor = useRef<string | null>(null);
  const visible = shown.slice(0, limit);

  function toggle(key: string, shift: boolean) {
    const keys = visible.map((p) => p.key);
    // Read the anchor now: React runs the updater later, after it has moved.
    const from = shift ? anchor.current : null;
    setSelected((s) => selectRange(s, keys, from, key));
    anchor.current = key;
  }

  const allVisibleSelected = visible.length > 0 && visible.every((p) => selected.has(p.key));

  return (
    <div className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-2xl tracking-tight text-landing">Network</h1>
          <p className="mt-1 text-sm text-muted">
            Who you know, and where they have worked, so a job at one of those companies can start with a referral.
            Stored in <span className="font-mono">data/network-people.tsv</span> and{" "}
            <span className="font-mono">data/network-history.tsv</span>; <span className="font-mono">contacto</span> and the application
            pages use everyone you haven&apos;t skipped, closest first, with confirmed employers.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted">
          {exportFile.exists ? (
            <span>
              <span className="font-mono">Connections.csv</span> · {exportFile.modified} · {people.length} people
            </span>
          ) : null}
          {people.length ? (
            <Button variant="outline" size="sm" onClick={() => setPasting({ returnTo: null })} title="Add employers from a Claude history-research reply">
              <ClipboardPaste className="size-3.5" />
              Paste Claude’s reply
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={runImport} disabled={!exportFile.exists || busy === "import"}>
            {busy === "import" ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
            {people.length ? "Re-import" : "Import"}
          </Button>
        </div>
      </div>

      {message ? (
        <p role="status" className="mt-4 rounded-lg border border-border bg-surface/50 px-3 py-2 text-sm text-muted">
          {message}
        </p>
      ) : null}

      {!exportFile.exists && people.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-border bg-surface/30 p-5 text-sm text-muted">
          <p className="font-medium text-foreground">No LinkedIn export yet.</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>LinkedIn → Settings → Data privacy → Get a copy of your data → choose Connections.</li>
            <li>When LinkedIn emails the link, unzip it and put Connections.csv in your data folder.</li>
            <li>Come back here and press Import.</li>
          </ol>
        </div>
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            {CLOSENESS_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => {
                  setCloseness(f.value);
                  setLimit(PAGE);
                }}
                className={closeness === f.value ? ON : OFF}
              >
                {f.label} <span className="tabular-nums text-faint">{counts[`c:${f.value}`] ?? 0}</span>
              </button>
            ))}
            <Button className="ml-auto" size="sm" onClick={() => setTriage(unreviewed)} disabled={!unreviewed.length}>
              <Sparkles className="size-3.5" />
              Triage unreviewed ({unreviewed.length})
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {HISTORY_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => {
                  setHistory(f.value);
                  setLimit(PAGE);
                }}
                className={history === f.value ? ON : OFF}
              >
                {f.label} <span className="tabular-nums text-faint">{counts[`h:${f.value}`] ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {CONTACT_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => {
                  setContact(f.value);
                  setLimit(PAGE);
                }}
                className={contact === f.value ? ON : OFF}
              >
                {f.label} <span className="tabular-nums text-faint">{counts[`k:${f.value}`] ?? 0}</span>
              </button>
            ))}
            <label className="relative ml-auto w-full sm:w-64">
              <span className="sr-only">Search name or company</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(PAGE);
                }}
                placeholder="Name or company, past ones too"
                className="w-full rounded-md border border-border bg-surface py-1.5 pl-8 pr-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              />
            </label>
          </div>

          {selected.size ? (
            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-brand/30 bg-brand-soft/40 px-3 py-2 text-sm">
              <span className="font-medium">{selected.size} selected</span>
              <span className="text-muted">Set to</span>
              {CLOSENESS_OPTIONS.map((o) => (
                <Button key={o.value} variant="outline" size="sm" disabled={busy === "bulk"} onClick={() => bulkSet(o.value)}>
                  {o.label}
                </Button>
              ))}
              <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
              <Button variant="outline" size="sm" disabled={busy === "bulk"} onClick={bulkContacted}>
                Mark contacted today
              </Button>
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
              <div className="basis-full border-t border-brand/20 pt-2">
                <HistoryPromptActions people={people.filter((p) => selected.has(p.key))} claudeUrl={claudeUrl} />
              </div>
            </div>
          ) : null}

          <div className="mt-4 overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-surface/60 text-left text-xs uppercase tracking-[0.12em] text-muted">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label="Select all shown"
                      checked={allVisibleSelected}
                      onChange={() =>
                        setSelected((s) => {
                          const next = new Set(s);
                          for (const p of visible) {
                            if (allVisibleSelected) next.delete(p.key);
                            else next.add(p.key);
                          }
                          return next;
                        })
                      }
                    />
                  </th>
                  {sortHeader("name", "Name")}
                  <th className="px-3 py-2">Title</th>
                  {sortHeader("company", "Company")}
                  {sortHeader("connected", "Connected")}
                  {sortHeader("contacted", "Last contacted")}
                  <th className="px-3 py-2">Closeness</th>
                  <th className="px-3 py-2">History</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((p) => {
                  const past = p.history.filter((h) => h.status === "confirmed" && h.current !== "yes").length;
                  const href = profileHref(p.linkedin);
                  return (
                    <tr
                      key={p.key}
                      className={cn("cursor-pointer border-t border-border hover:bg-surface-hover/60", openKey === p.key && "bg-brand-soft/30")}
                      onClick={() => setOpenKey(p.key)}
                    >
                      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${p.name}`}
                          title="Shift-click to select every row between this and the last one you clicked"
                          checked={selected.has(p.key)}
                          onChange={(e) => toggle(p.key, (e.nativeEvent as MouseEvent).shiftKey === true)}
                          // Shift-click would otherwise also highlight the text between the two rows.
                          onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-medium text-foreground">{p.name}</span>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="ml-1.5 inline-flex align-middle text-faint hover:text-brand-text"
                            aria-label={`${p.name} on LinkedIn`}
                          >
                            <ExternalLink className="size-3.5" />
                          </a>
                        ) : null}
                        {p.in_export !== "yes" ? (
                          <span className="ml-2 inline-flex items-center gap-1 text-xs text-faint" title="Not in your latest LinkedIn export">
                            <UserX className="size-3" /> not in export
                          </span>
                        ) : null}
                        {p.notes ? <p className="mt-0.5 line-clamp-1 text-xs text-muted">{p.notes}</p> : null}
                      </td>
                      <td className="px-3 py-2 text-foreground">{p.position || <span className="text-faint">—</span>}</td>
                      <td className="px-3 py-2 text-foreground">{p.company || <span className="text-faint">none listed</span>}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted">{p.connected_on || "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                        {p.last_contacted ? <span className="text-foreground">{p.last_contacted}</span> : <span className="text-faint">never</span>}
                      </td>
                      <td className="px-3 py-2">{closenessLabel(p.closeness)}</td>
                      <td className="px-3 py-2">
                        <Badge tone={historyTone(p.history_state)}>{historyLabel(p.history_state)}</Badge>
                        {readFailed(p) ? (
                          <Badge tone="warn" className="ml-1" title={p.profile_read_note || "the automatic read was interrupted"}>
                            Read failed
                          </Badge>
                        ) : null}
                        {past ? <span className="ml-2 text-xs text-muted">{past} past</span> : null}
                      </td>
                    </tr>
                  );
                })}
                {!visible.length ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-8 text-center text-sm text-muted">
                      Nobody matches these filters.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {shown.length > visible.length ? (
            <div className="mt-3 text-center">
              <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
                Show more ({shown.length - visible.length} left)
              </Button>
            </div>
          ) : null}
        </>
      )}

      <PersonPanel
        key={open?.key ?? "none"}
        person={open}
        claudeUrl={claudeUrl}
        onClose={() => setOpenKey(null)}
        onChanged={reload}
        onPasteReply={() => {
          setPasting({ returnTo: openKey });
          setOpenKey(null);
        }}
      />
      {pasting ? (
        <ResearchReplyDialog
          people={people}
          onClose={() => {
            setOpenKey(pasting.returnTo);
            setPasting(null);
          }}
          onAdded={async (msg) => {
            setMessage(msg);
            await reload();
            setOpenKey(pasting.returnTo);
            setPasting(null);
          }}
        />
      ) : null}
      {triage ? (
        <TriageDialog
          queue={triage}
          onClose={async () => {
            setTriage(null);
            await reload();
          }}
        />
      ) : null}
    </div>
  );
}
