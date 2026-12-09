"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLink, Undo2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { closenessLabel, profileHref, type NetworkPerson } from "@/lib/network-view.mjs";
import { errorOf, networkAction, personId } from "@/components/network/network-api";

type Decision = { index: number; person: NetworkPerson; value: string | null };

/**
 * One unreviewed connection at a time: C close, K know them, O contact, S skip,
 * → or L later, Z undo, Esc done. Each decision is saved as it is made, in
 * order, so closing the dialog midway keeps everything decided so far.
 */
export function TriageDialog({ queue, onClose }: { queue: NetworkPerson[]; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [error, setError] = useState("");
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const person = queue[index];

  function save(p: NetworkPerson, value: string) {
    // Chained so a fast run of keys lands in the order it was typed.
    writes.current = writes.current.then(async () => {
      const r = await networkAction({ action: "set", urls: [personId(p)], closeness: value });
      if (!r.ok) setError(`${p.name}: ${errorOf(r, "not saved")}`);
    });
  }

  function decide(value: string | null) {
    if (!person) return;
    if (value) save(person, value);
    setDecisions((d) => [...d, { index, person, value }]);
    setIndex((i) => i + 1);
  }

  function undo() {
    const last = decisions.at(-1);
    if (!last) return;
    if (last.value) save(last.person, "unreviewed");
    setDecisions((d) => d.slice(0, -1));
    setIndex(last.index);
  }

  async function finish() {
    await writes.current;
    onClose();
  }

  const decideRef = useRef(decide);
  const undoRef = useRef(undo);
  useEffect(() => {
    decideRef.current = decide;
    undoRef.current = undo;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      const map: Record<string, string | null> = { c: "close", k: "know", o: "contact", s: "skip", l: null, arrowright: null };
      if (k in map) {
        e.preventDefault();
        decideRef.current(map[k]);
      } else if (k === "z" || k === "backspace") {
        e.preventDefault();
        undoRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const decided = decisions.filter((d) => d.value).length;
  const href = person ? profileHref(person.linkedin) : "";

  return (
    <Modal isOpen onClose={finish} labelledBy="network-triage-title" panelClassName="max-w-md">
      <p id="network-triage-title" className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">
        Triage · {Math.min(index + 1, queue.length)} of {queue.length} · {decided} decided
      </p>
      {person ? (
        <div className="mt-4 rounded-xl border border-border bg-surface/50 p-4">
          <p className="font-display text-xl tracking-tight text-landing">{person.name}</p>
          <p className="mt-1 text-sm text-muted">{[person.position, person.company].filter(Boolean).join(" @ ") || "No employer listed"}</p>
          <p className="mt-1 text-xs text-faint">
            {person.connected_on ? `Connected ${person.connected_on}` : null}
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="ml-2 inline-flex items-center gap-1 text-brand-text hover:underline">
                profile <ExternalLink className="size-3" />
              </a>
            ) : null}
          </p>
        </div>
      ) : (
        <p className="mt-4 text-sm text-muted">That’s everyone in this pass. {decided} marked; anyone you left for later is still unreviewed.</p>
      )}

      {person ? (
        <div className="mt-4 grid grid-cols-5 gap-2">
          <Button onClick={() => decide("close")}>
            Close <kbd className="text-[10px] opacity-70">C</kbd>
          </Button>
          <Button variant="secondary" onClick={() => decide("know")}>
            Know <kbd className="text-[10px] opacity-70">K</kbd>
          </Button>
          <Button variant="secondary" onClick={() => decide("contact")} title="A connection you keep, but don't know well enough to ask for a referral">
            Contact <kbd className="text-[10px] opacity-70">O</kbd>
          </Button>
          <Button variant="secondary" onClick={() => decide("skip")}>
            Skip <kbd className="text-[10px] opacity-70">S</kbd>
          </Button>
          <Button variant="ghost" onClick={() => decide(null)}>
            Later <kbd className="text-[10px] opacity-70">→</kbd>
          </Button>
        </div>
      ) : null}

      <div className="mt-4 flex items-center gap-2 text-xs text-muted">
        <Button variant="ghost" size="sm" onClick={undo} disabled={!decisions.length}>
          <Undo2 className="size-3.5" /> Undo <kbd className="opacity-70">Z</kbd>
        </Button>
        {decisions.at(-1) ? (
          <span>
            Last: {decisions.at(-1)!.person.name} → {decisions.at(-1)!.value ? closenessLabel(decisions.at(-1)!.value!) : "later"}
          </span>
        ) : null}
        <Button variant="outline" size="sm" className="ml-auto" onClick={finish}>
          Done <kbd className="opacity-70">Esc</kbd>
        </Button>
      </div>
      {error ? <p className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p> : null}
    </Modal>
  );
}
