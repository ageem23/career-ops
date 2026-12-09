"use client";

import { useState, type FormEvent } from "react";
import { Check, ClipboardPaste, ExternalLink, Loader2, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  CLOSENESS_OPTIONS,
  employerYears,
  historyLabel,
  historyTone,
  profileHref,
  readFailed,
  splitEmployers,
  type EmployerRow,
  type NetworkPerson,
} from "@/lib/network-view.mjs";
import { errorOf, networkAction, personId } from "@/components/network/network-api";
import { HistoryPromptActions } from "@/components/network/research-reply";

const INPUT =
  "w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-brand/50";

const SOURCE_LABEL: Record<string, string> = {
  export: "LinkedIn export", search: "web search", pasted: "LinkedIn paste", manual: "you", profile: "LinkedIn profile (nightly read)",
};

type Draft = { company: string; title: string; start: string; end: string; current: boolean };
const EMPTY: Draft = { company: "", title: "", start: "", end: "", current: false };

type Parsed = Draft & { include: boolean };

/**
 * Paste the Experience section copied off their LinkedIn profile, check the
 * roles read from it, and add the ones you keep. network.mjs does the reading;
 * nothing is saved until "Add".
 */
function ExperiencePaste({ personUrl, onAdded }: { personUrl: string; onAdded: (message: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Parsed[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function read() {
    setBusy(true);
    setError("");
    const r = await networkAction({ action: "parse-experience", text });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r, "Could not read that text."));
    const roles = (r.body.roles as Array<Draft>) ?? [];
    if (!roles.length) return setError("No roles found. Copy from the Experience heading down to the last job’s dates.");
    setRows(roles.map((x) => ({ ...x, include: true })));
  }

  async function add() {
    const keep = (rows ?? []).filter((x) => x.include && x.company.trim());
    if (!keep.length) return;
    setBusy(true);
    setError("");
    const r = await networkAction({
      action: "history-add",
      rows: keep.map((x) => ({
        url: personUrl, company: x.company.trim(), title: x.title.trim(), start: x.start.trim(), end: x.current ? "" : x.end.trim(),
        current: x.current, source: "pasted", status: "confirmed",
      })),
    });
    setBusy(false);
    if (!r.ok) return setError(errorOf(r, "Could not add those employers."));
    const n = (k: string) => (Array.isArray(r.body[k]) ? (r.body[k] as unknown[]).length : 0);
    setOpen(false);
    setText("");
    setRows(null);
    await onAdded(`Added ${n("added")} employer(s)${n("merged") ? `, filled in ${n("merged")} already listed` : ""}${n("skipped") ? `, ${n("skipped")} already on file` : ""}.`);
  }

  const update = (i: number, patch: Partial<Parsed>) => setRows((rs) => (rs ?? []).map((x, j) => (j === i ? { ...x, ...patch } : x)));

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ClipboardPaste className="size-3.5" /> Paste from LinkedIn
      </Button>
    );
  }
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-border bg-surface/50 p-3">
      {rows ? (
        <>
          <p className="text-xs text-muted">Check each role, fix anything misread, untick what you don’t want.</p>
          <ul className="space-y-2">
            {rows.map((x, i) => (
              <li key={i} className={cn("grid grid-cols-[auto_1fr_1fr] gap-1.5 rounded-md border border-border p-2", !x.include && "opacity-50")}>
                <input type="checkbox" checked={x.include} onChange={(e) => update(i, { include: e.target.checked })} aria-label={`Include ${x.company}`} className="row-span-3 mt-2" />
                <input className={INPUT} value={x.company} onChange={(e) => update(i, { company: e.target.value })} aria-label="Company" />
                <input className={INPUT} value={x.title} onChange={(e) => update(i, { title: e.target.value })} placeholder="Title" aria-label="Title" />
                <input className={INPUT} value={x.start} onChange={(e) => update(i, { start: e.target.value })} placeholder="Start" aria-label="Start year" />
                <input className={INPUT} value={x.current ? "" : x.end} disabled={x.current} onChange={(e) => update(i, { end: e.target.value })} placeholder={x.current ? "now" : "End"} aria-label="End year" />
                <label className="col-span-2 flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" checked={x.current} onChange={(e) => update(i, { current: e.target.checked })} /> Works there now
                </label>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !rows.some((x) => x.include)} onClick={add}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              Add {rows.filter((x) => x.include).length}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRows(null)}>
              Back to text
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted">
            On their LinkedIn profile, open Experience (“Show all” if there is one), select from the heading to the last job, copy, and paste here.
          </p>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className={cn(INPUT, "font-mono text-xs")} aria-label="Pasted Experience section" />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !text.trim()} onClick={read}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Read roles
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {error ? <p className="text-xs text-red-700 dark:text-red-400">{error}</p> : null}
    </div>
  );
}

function EmployerForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: Draft;
  submitLabel: string;
  busy: boolean;
  onSubmit: (d: Draft) => void;
  onCancel?: () => void;
}) {
  const [d, setD] = useState(initial);
  const set = (k: keyof Draft) => (e: { target: { value: string; checked?: boolean } }) =>
    setD((x) => ({ ...x, [k]: k === "current" ? Boolean(e.target.checked) : e.target.value }));
  function submit(e: FormEvent) {
    e.preventDefault();
    if (d.company.trim()) onSubmit(d);
  }
  return (
    <form onSubmit={submit} className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-surface/50 p-3">
      <input className={cn(INPUT, "col-span-2")} placeholder="Company" value={d.company} onChange={set("company")} required aria-label="Company" />
      <input className={cn(INPUT, "col-span-2")} placeholder="Title (optional)" value={d.title} onChange={set("title")} aria-label="Title" />
      <input className={INPUT} placeholder="Start year" value={d.start} onChange={set("start")} aria-label="Start year" />
      <input className={INPUT} placeholder="End year" value={d.end} onChange={set("end")} disabled={d.current} aria-label="End year" />
      <label className="col-span-2 flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={d.current} onChange={set("current")} /> Works there now
      </label>
      <div className="col-span-2 flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !d.company.trim()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** One connection: closeness, notes and employer history. Writes through /api/network. */
export function PersonPanel({
  person,
  claudeUrl,
  onClose,
  onChanged,
  onPasteReply,
}: {
  person: NetworkPerson | null;
  claudeUrl: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onPasteReply: () => void;
}) {
  // The parent keys this component by person, so all of this starts fresh for each one.
  const [notes, setNotes] = useState(person?.notes ?? "");
  const [editing, setEditing] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  if (!person) return null;
  const id = personId(person);
  const href = profileHref(person.linkedin);
  const { live, rejected } = splitEmployers(person.history);

  async function act(tag: string, payload: Record<string, unknown>, fallback: string) {
    setBusy(tag);
    setError("");
    const r = await networkAction(payload);
    if (r.ok) await onChanged();
    else setError(errorOf(r, fallback));
    setBusy("");
    return r.ok;
  }

  // Rows the nightly read took off their Experience page, still to confirm.
  const fromProfile = live.filter((h) => h.source === "profile" && h.status === "proposed");

  async function confirmAllFromProfile() {
    setBusy("confirm-all");
    setError("");
    let failed = 0;
    for (const h of fromProfile) {
      const r = await networkAction({ action: "history-set", id: h.id, status: "confirmed" });
      if (!r.ok) failed++;
    }
    await onChanged();
    setBusy("");
    if (failed) setError(`Could not confirm ${failed} of ${fromProfile.length}.`);
  }

  const draftPayload = (d: Draft) => ({ company: d.company.trim(), title: d.title.trim(), start: d.start.trim(), end: d.current ? "" : d.end.trim() });

  return (
    <Modal
      isOpen
      onClose={onClose}
      labelledBy="network-person-title"
      overlayClassName="items-stretch justify-end p-0"
      panelClassName="max-h-none h-full max-w-lg rounded-none border-y-0 border-r-0"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="network-person-title" className="font-display text-xl tracking-tight text-landing">
            {person.name}
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {[person.position, person.company].filter(Boolean).join(" @ ") || "No employer listed"}
            {person.connected_on ? <span className="text-faint"> · connected {person.connected_on}</span> : null}
          </p>
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-brand-text hover:underline">
              LinkedIn profile <ExternalLink className="size-3" />
            </a>
          ) : null}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close">
          <X className="size-4" />
        </Button>
      </div>

      {error ? <p className="mt-3 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-400">{error}</p> : null}

      <section className="mt-5">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Closeness</h3>
        <div className="mt-2 inline-flex overflow-hidden rounded-md border border-border">
          {CLOSENESS_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              disabled={!!busy}
              onClick={() => act("closeness", { action: "set", urls: [id], closeness: o.value }, "Could not save closeness.")}
              className={cn(
                "border-r border-border px-3 py-1.5 text-xs font-medium last:border-r-0 max-sm:min-h-[44px]",
                (person.closeness || "unreviewed") === o.value ? "bg-brand-soft text-brand-text" : "text-muted hover:bg-surface-hover",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </section>

      <section className="mt-5">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Notes</h3>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="How you know them, e.g. my manager at Globex 2016–2019"
          className={cn(INPUT, "mt-2 resize-y")}
          aria-label="Notes"
        />
        {notes !== (person.notes ?? "") ? (
          <Button size="sm" className="mt-2" disabled={busy === "notes"} onClick={() => act("notes", { action: "note", url: id, text: notes }, "Could not save the note.")}>
            Save note
          </Button>
        ) : null}
      </section>

      <section className="mt-5">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Last contacted</h3>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={person.last_contacted || ""}
            max={new Date().toLocaleDateString("en-CA")}
            disabled={!!busy}
            onChange={(e) => {
              if (e.target.value) act("contacted", { action: "contacted", urls: [id], date: e.target.value }, "Could not save the date.");
            }}
            className={cn(INPUT, "w-auto")}
            aria-label="Last contacted"
          />
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act("contacted", { action: "contacted", urls: [id] }, "Could not save the date.")}>
            Today
          </Button>
          {person.last_contacted ? (
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => act("contacted", { action: "contacted", urls: [id], clear: true }, "Could not clear the date.")}>
              Clear
            </Button>
          ) : (
            <span className="text-xs text-faint">never</span>
          )}
        </div>
      </section>

      <section className="mt-5">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Employers</h3>
          <Badge tone={historyTone(person.history_state)}>{historyLabel(person.history_state)}</Badge>
          {fromProfile.length > 1 ? (
            <Button size="sm" variant="outline" className="ml-auto" disabled={!!busy} onClick={confirmAllFromProfile}>
              {busy === "confirm-all" ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
              Confirm all {fromProfile.length} from profile
            </Button>
          ) : null}
        </div>
        {person.profile_read ? (
          <p
            className={cn(
              "mt-2 rounded-md px-3 py-2 text-xs",
              readFailed(person) ? "bg-amber-500/10 text-amber-800 dark:text-amber-400" : "text-muted",
            )}
          >
            {person.profile_read === "ok"
              ? `Read from their LinkedIn profile on ${person.profile_read_on}${person.profile_read_note ? ` (${person.profile_read_note})` : ""}.`
              : person.profile_read === "failed"
                ? `The nightly read on ${person.profile_read_on} failed: ${person.profile_read_note || "no reason recorded"}. It won’t retry; use “Paste from LinkedIn” below.`
                : `The nightly read on ${person.profile_read_on} was cut off before it finished. It won’t retry; use “Paste from LinkedIn” below.`}
          </p>
        ) : null}
        <ul className="mt-2 space-y-2">
          {live.map((h: EmployerRow) =>
            editing === h.id ? (
              <li key={h.id}>
                <EmployerForm
                  initial={{ company: h.company, title: h.title, start: h.start, end: h.end, current: h.current === "yes" }}
                  submitLabel={h.status === "proposed" ? "Save and confirm" : "Save"}
                  busy={busy === `edit-${h.id}`}
                  onCancel={() => setEditing(null)}
                  onSubmit={async (d) => {
                    const ok = await act(
                      `edit-${h.id}`,
                      { action: "history-set", id: h.id, ...draftPayload(d), current: d.current, status: "confirmed" },
                      "Could not save the employer.",
                    );
                    if (ok) setEditing(null);
                  }}
                />
              </li>
            ) : (
              <li
                key={h.id}
                className={cn("rounded-lg border px-3 py-2", h.status === "proposed" ? "border-amber-500/40 bg-amber-500/5" : "border-border")}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      <span className="font-medium text-foreground">{h.company}</span>
                      {h.title ? <span className="text-muted"> · {h.title}</span> : null}
                    </p>
                    <p className="mt-0.5 text-xs text-faint">
                      {employerYears(h)}
                      {employerYears(h) ? " · " : ""}
                      {h.status === "proposed" ? "suggested by " : "from "}
                      {SOURCE_LABEL[h.source] ?? h.source}
                      {profileHref(h.source_url) ? (
                        <a href={profileHref(h.source_url)} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center gap-0.5 text-brand-text hover:underline">
                          source <ExternalLink className="size-3" />
                        </a>
                      ) : null}
                    </p>
                    {h.evidence ? <p className="mt-1 text-xs text-muted">{h.evidence}</p> : null}
                  </div>
                  {h.source !== "export" ? (
                    <div className="flex shrink-0 gap-1">
                      {h.status === "proposed" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!!busy}
                          onClick={() => act(`ok-${h.id}`, { action: "history-set", id: h.id, status: "confirmed" }, "Could not confirm.")}
                        >
                          <Check className="size-3.5" /> Confirm
                        </Button>
                      ) : null}
                      <Button size="icon" variant="ghost" disabled={!!busy} onClick={() => setEditing(h.id)} aria-label={`Edit ${h.company}`}>
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={() => act(`no-${h.id}`, { action: "history-set", id: h.id, status: "rejected" }, "Could not reject.")}
                        aria-label={`Reject ${h.company}`}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              </li>
            ),
          )}
          {!live.length ? <li className="text-sm text-muted">No employers yet.</li> : null}
        </ul>

        {adding ? (
          <div className="mt-2">
            <EmployerForm
              initial={EMPTY}
              submitLabel="Add employer"
              busy={busy === "add"}
              onCancel={() => setAdding(false)}
              onSubmit={async (d) => {
                const ok = await act(
                  "add",
                  { action: "history-add", rows: [{ url: id, ...draftPayload(d), current: d.current, source: "manual" }] },
                  "Could not add the employer.",
                );
                if (ok) setAdding(false);
              }}
            />
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-start gap-2">
            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
              <Plus className="size-3.5" /> Add employer
            </Button>
            <ExperiencePaste
              personUrl={id}
              onAdded={async (message) => {
                setInfo(message);
                await onChanged();
              }}
            />
          </div>
        )}
        {info ? <p className="mt-2 text-xs text-muted">{info}</p> : null}

        <div className="mt-3 rounded-lg border border-border bg-surface/40 p-3">
          <p className="text-xs text-muted">
            Or have Claude look for past employers in public sources. Turn on Research before sending, then paste its reply back with{" "}
            <button type="button" onClick={onPasteReply} className="text-brand-text hover:underline">
              Paste Claude’s reply
            </button>
            .
          </p>
          <div className="mt-2">
            <HistoryPromptActions people={[person]} claudeUrl={claudeUrl} compact />
          </div>
        </div>

        {rejected.length ? (
          <div className="mt-3 text-xs">
            <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={() => setShowRejected((v) => !v)}>
              {showRejected ? "Hide" : "Show"} {rejected.length} rejected
            </button>
            {showRejected ? (
              <ul className="mt-2 space-y-1">
                {rejected.map((h) => (
                  <li key={h.id} className="flex items-center gap-2 text-muted">
                    <span className="line-through">{h.company}</span>
                    <span className="text-faint">{employerYears(h)}</span>
                    <button
                      type="button"
                      disabled={!!busy}
                      className="ml-auto inline-flex items-center gap-1 text-brand-text hover:underline"
                      onClick={() => act(`re-${h.id}`, { action: "history-set", id: h.id, status: "proposed" }, "Could not restore.")}
                    >
                      <RotateCcw className="size-3" /> Restore for review
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="mt-6 border-t border-border pt-4">
        {person.history_complete === "yes" ? (
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act("complete", { action: "complete", url: id, undo: true }, "Could not reopen.")}>
            <RotateCcw className="size-3.5" /> Reopen history
          </Button>
        ) : (
          <Button size="sm" disabled={!!busy || live.some((h) => h.status === "proposed")} onClick={() => act("complete", { action: "complete", url: id }, "Could not save.")}>
            <Check className="size-3.5" /> Mark history complete
          </Button>
        )}
        {person.history_complete !== "yes" && live.some((h) => h.status === "proposed") ? (
          <p className="mt-1 text-xs text-faint">Confirm or reject the suggestions first.</p>
        ) : null}
      </section>
    </Modal>
  );
}
