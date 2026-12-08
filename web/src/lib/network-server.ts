import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import type { NetworkPerson } from "@/lib/network-view.mjs";
import { hasWarmLeads, type WarmCompanies, type WarmLeads } from "@/lib/network-warm.mjs";
import { contactsToCheck } from "@/lib/network-research.mjs";

// The Network page orchestrates the root network.mjs (personal extension):
// every read and write goes through that script, which owns the file format,
// the lock and every rule. Nothing here touches data/network-*.tsv directly.

export type NetworkResult = { ok: boolean; status: number; body: Record<string, unknown> };

export function runNetwork(args: string[], stdin?: string): Promise<NetworkResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [rootScript("network"), ...args, "--json"], {
      cwd: resolveCodeRoot(process.cwd(), process.env),
      env: process.env,
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString()));
    child.stderr.on("data", (c: Buffer) => (err += c.toString()));
    const killer = setTimeout(() => child.kill("SIGTERM"), 30_000);
    child.on("error", () => {
      clearTimeout(killer);
      resolve({ ok: false, status: 500, body: { error: "Could not start network.mjs." } });
    });
    child.on("close", (code) => {
      clearTimeout(killer);
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(out);
      } catch {
        body = { error: err.trim() || `network.mjs exited ${code}` };
      }
      // Exit 2 is bad input (a 400); 1 is not-found or a failed write.
      const status = code === 0 ? 200 : code === 2 ? 400 : /^No /.test(String(body.error ?? "")) ? 404 : 500;
      resolve({ ok: code === 0, status, body });
    });
    if (stdin != null) child.stdin.write(stdin);
    child.stdin.end();
  });
}

export async function readNetwork(): Promise<{ people: NetworkPerson[]; error: string }> {
  const r = await runNetwork(["list"]);
  if (!r.ok) return { people: [], error: String(r.body.error ?? "Could not read your network.") };
  return { people: (r.body.people as NetworkPerson[]) ?? [], error: "" };
}

/**
 * People you know at `company` (close/know-them, confirmed employer rows), for
 * the application page. null when there is nobody, or when the network can't
 * be read: the Outreach card then simply has no warm-leads block.
 */
export async function networkLeadsFor(company: string): Promise<WarmLeads | null> {
  if (!company.trim() || !fs.existsSync(/* turbopackIgnore: true */ path.join(careerOpsRoot(), "data", "network-people.tsv"))) return null;
  const r = await runNetwork(["lookup", `--company=${company}`]);
  if (!r.ok) return null;
  const leads = r.body as unknown as WarmLeads;
  return Array.isArray(leads.current) && Array.isArray(leads.past) && hasWarmLeads(leads) ? leads : null;
}

/**
 * Which of these companies you know someone at, for marking tracker and
 * follow-up rows. {} when there is no network yet or it can't be read, so the
 * lists simply show no marks.
 */
export async function warmCompaniesFor(companies: string[]): Promise<WarmCompanies> {
  const names = [...new Set(companies.map((c) => c.trim()).filter(Boolean))];
  if (!names.length || !fs.existsSync(/* turbopackIgnore: true */ path.join(careerOpsRoot(), "data", "network-people.tsv"))) return {};
  const r = await runNetwork(["companies"], JSON.stringify(names));
  const found = r.ok ? r.body.companies : null;
  return found && typeof found === "object" ? (found as WarmCompanies) : {};
}

/**
 * The close/know-them contacts whose employer history rides along on this
 * application's deep research and contacto prompts, and against whom a pasted
 * reply is read. Notes are blanked: they never leave the server for a prompt.
 * Empty when there is no network or it can't be read.
 */
export async function contactsForCheck(): Promise<{ people: NetworkPerson[]; omitted: number }> {
  if (!fs.existsSync(/* turbopackIgnore: true */ path.join(careerOpsRoot(), "data", "network-people.tsv"))) return { people: [], omitted: 0 };
  const r = await runNetwork(["list", "--closeness=close,know"]);
  if (!r.ok || !Array.isArray(r.body.people)) return { people: [], omitted: 0 };
  const picked = contactsToCheck(r.body.people as NetworkPerson[]);
  return { people: picked.people.map((p) => ({ ...p, notes: "" })), omitted: picked.omitted };
}

/** The export on disk, so the page can say when it was last downloaded. */
export function exportInfo(): { exists: boolean; modified: string } {
  try {
    const stat = fs.statSync(/* turbopackIgnore: true */ path.join(careerOpsRoot(), "data", "Connections.csv"));
    return { exists: true, modified: stat.mtime.toISOString().slice(0, 10) };
  } catch {
    return { exists: false, modified: "" };
  }
}
