import { spawn } from "node:child_process";
import fs from "node:fs";
import { careerOpsRoot } from "@/lib/career-ops";
import { KNOWN, resolveCli } from "@/lib/clis";
import { runCliHandoff } from "@/lib/cli-handoff-server.mjs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { defaultHandoffDir } from "@/lib/handoff-prompt-file.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Opens a visible terminal in the project folder running a non-Claude CLI
// interactively, optionally pointed at a prompt file (cli-handoff-server.mjs).
// The body names only the CLI, the prompt and a label; the folder and binary
// are decided here. Same-origin and loopback are enforced for every request by
// src/proxy.ts before this handler runs.
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "The handoff request is not valid JSON." }, { status: 400 });
  }
  let dataRoot: string;
  try {
    dataRoot = careerOpsRoot();
  } catch (err) {
    // UnsafeDataRootError: its message is one line naming the setting to change.
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
  const result = await runCliHandoff(body, {
    resolveCli,
    cliName: (id: string) => KNOWN.find((c) => c.id === id)?.name,
    codeRoot: resolveCodeRoot(process.cwd(), process.env),
    dataRoot,
    handoffDir: defaultHandoffDir(),
    platform: process.platform,
    env: process.env,
    fs,
    spawn,
  });
  return Response.json(result.body, { status: result.status });
}
