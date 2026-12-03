"use client";

import { useState, type FormEvent } from "react";
import { Check, ExternalLink, Loader2, Pencil, Plus, RotateCcw, X } from "lucide-react";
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
  splitEmployers,
  type EmployerRow,
  type NetworkPerson,
} from "@/lib/network-view.mjs";
import { errorOf, networkAction, personId } from "@/components/network/network-api";

const INPUT =
  "w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-brand/50";

const SOURCE_LABEL: Record<string, string> = { export: "LinkedIn export", search: "web search", pasted: "pasted", manual: "you" };

type Draft = { company: string; title: string; start: string; end: string; current: boolean };
const EMPTY: Draft = { company: "", title: "", start: "", end: "", current: false };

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
  onClose,
  onChanged,
}: {
  person: NetworkPerson | null;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  // The parent keys this component by person, so all of this starts fresh for each one.
  const [notes, setNotes] = useState(person?.notes ?? "");
  const [editing, setEditing] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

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
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">Employers</h3>
          <Badge tone={historyTone(person.history_state)}>{historyLabel(person.history_state)}</Badge>
        </div>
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
          <Button variant="outline" size="sm" className="mt-2" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" /> Add employer
          </Button>
        )}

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
