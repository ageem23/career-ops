"use client";

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CONFIG_KEY, subscribeConfig } from "@/lib/config-events.mjs";
import { handoffTargetFromRaw, postHandoff, type HandoffTarget } from "@/lib/cli-handoff-client.mjs";

export type HandoffStatus =
  | { phase: "idle" }
  | { phase: "pending"; text: string }
  | { phase: "done"; text: string }
  | { phase: "error"; text: string };

export type Handoff =
  | { kind: "claude" }
  | { kind: "cli"; id: string; name: string; status: HandoffStatus; launch: (prompt?: string, label?: string) => void };

function subscribe(onChange: () => void) {
  return subscribeConfig(window, onChange);
}

// The raw string, not the parsed object: useSyncExternalStore compares
// snapshots with Object.is, so a fresh parse each call would loop.
function readRaw(): string | null {
  try {
    return localStorage.getItem(CONFIG_KEY);
  } catch {
    return null;
  }
}

// The server has no Config, and Claude is what every page rendered before the
// terminal handoff existed, so SSR and hydration stay identical for Claude users.
function serverRaw(): string | null {
  return null;
}

/** Which handoff the Config page's CLI picks, kept live across Config saves. */
export function useHandoffTarget(): HandoffTarget {
  const raw = useSyncExternalStore(subscribe, readRaw, serverRaw);
  return useMemo(() => handoffTargetFromRaw(raw), [raw]);
}

/**
 * The handoff for this page: Claude Code links, or a terminal launch through
 * /api/cli-handoff with its in-flight and result state.
 */
export function useHandoff(): Handoff {
  const target = useHandoffTarget();
  // Tagged with the CLI it is about, so switching CLI on the Config page drops
  // the previous CLI's result instead of showing it under the new name.
  const [last, setLast] = useState<{ cliId: string; status: HandoffStatus } | null>(null);
  const inFlight = useRef(false);
  const cliId = target.kind === "cli" ? target.id : "";
  const name = target.kind === "cli" ? target.name : "";

  const launch = useCallback((prompt = "", label = "") => {
    if (!cliId || inFlight.current) return;
    inFlight.current = true;
    setLast({ cliId, status: { phase: "pending", text: `Opening ${name}…` } });
    void postHandoff(window.fetch.bind(window), { cliId, name, prompt, label }).then((outcome) => {
      inFlight.current = false;
      setLast({ cliId, status: { phase: outcome.ok ? "done" : "error", text: outcome.text } });
    });
  }, [cliId, name]);

  if (target.kind === "claude") return target;
  const status: HandoffStatus = last && last.cliId === cliId ? last.status : { phase: "idle" };
  return { kind: "cli", id: cliId, name, status, launch };
}
