import { readJsonObject } from "@/lib/json-body";
import { readNetwork, runNetwork, warmCompaniesFor } from "@/lib/network-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The Network page's reads and writes (personal extension). Each action maps to
// one network.mjs command; the script validates values and owns the write.

const CLOSENESS = ["unreviewed", "close", "know", "contact", "skip"];
const STATUSES = ["proposed", "confirmed", "rejected"];
const MAX_URLS = 200;

const str = (v: unknown, max = 300): string | null => (typeof v === "string" && v.length <= max ? v : null);

export async function GET() {
  const { people, error } = await readNetwork();
  if (error) return Response.json({ error }, { status: 500 });
  return Response.json({ people });
}

function bad(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

export async function POST(req: Request) {
  const body = await readJsonObject<Record<string, unknown>>(req);
  if (!body) return bad("bad json");
  const action = str(body.action, 40);

  // Read-only: which of these companies you know someone at (Follow-ups list).
  if (action === "warm-companies") {
    const companies = Array.isArray(body.companies) ? body.companies.map((c) => str(c)).filter((c): c is string => !!c) : null;
    if (!companies || companies.length > 5000) return bad("companies must list up to 5000 names");
    return Response.json({ companies: await warmCompaniesFor(companies) });
  }

  let args: string[];
  let stdin: string | undefined;
  switch (action) {
    case "import":
      args = ["import"];
      break;
    case "set": {
      const urls = Array.isArray(body.urls) ? body.urls.map((u) => str(u)).filter((u): u is string => !!u) : [];
      const closeness = str(body.closeness, 20);
      if (!urls.length || urls.length > MAX_URLS) return bad(`urls must list 1 to ${MAX_URLS} profiles`);
      if (!closeness || !CLOSENESS.includes(closeness)) return bad(`closeness must be one of: ${CLOSENESS.join(", ")}`);
      // A URL holding a comma would split; profile URLs never do.
      if (urls.some((u) => u.includes(","))) return bad("a profile URL cannot contain a comma");
      args = ["set", `--url=${urls.join(",")}`, `--closeness=${closeness}`];
      break;
    }
    case "complete": {
      const url = str(body.url);
      if (!url) return bad("url is required");
      args = ["complete", `--url=${url}`, ...(body.undo === true ? ["--undo"] : [])];
      break;
    }
    case "note": {
      const url = str(body.url);
      const text = str(body.text ?? "", 2000);
      if (!url || text == null) return bad("url and text are required");
      args = ["note", `--url=${url}`, `--text=${text}`];
      break;
    }
    case "contacted": {
      const urls = Array.isArray(body.urls) ? body.urls.map((u) => str(u)).filter((u): u is string => !!u) : [];
      if (!urls.length || urls.length > MAX_URLS) return bad(`urls must list 1 to ${MAX_URLS} profiles`);
      if (urls.some((u) => u.includes(","))) return bad("a profile URL cannot contain a comma");
      args = ["contacted", `--url=${urls.join(",")}`];
      if (body.clear === true) args.push("--clear");
      else if (body.date != null) {
        const date = str(body.date, 10);
        if (!date) return bad("date must be YYYY-MM-DD");
        args.push(`--date=${date}`);
      }
      break;
    }
    case "parse-experience": {
      const text = str(body.text, 100_000);
      if (!text || !text.trim()) return bad("paste the Experience section first");
      args = ["parse-experience"];
      stdin = text;
      break;
    }
    case "history-add": {
      const rows = Array.isArray(body.rows) ? body.rows : null;
      if (!rows || !rows.length || rows.length > 100) return bad("rows must list 1 to 100 employers");
      args = ["history-add", "--stdin"];
      stdin = JSON.stringify(rows);
      break;
    }
    case "history-set": {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) return bad("id must be an employer row number");
      args = ["history-set", `--id=${id}`];
      const status = str(body.status ?? "", 20);
      if (status) {
        if (!STATUSES.includes(status)) return bad(`status must be one of: ${STATUSES.join(", ")}`);
        args.push(`--status=${status}`);
      }
      for (const f of ["company", "title", "start", "end"]) {
        if (body[f] == null) continue;
        const v = str(body[f], 200);
        if (v == null) return bad(`${f} is too long`);
        args.push(`--${f}=${v}`);
      }
      if (body.current === true) args.push("--current");
      if (body.current === false) args.push("--past");
      break;
    }
    default:
      return bad("unknown action");
  }

  const r = await runNetwork(args, stdin);
  return Response.json(r.body, { status: r.status });
}
