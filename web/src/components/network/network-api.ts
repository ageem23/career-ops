import type { NetworkPerson } from "@/lib/network-view.mjs";

export type ApiResult = { ok: boolean; body: Record<string, unknown> };

/** One /api/network action. Never throws: a network failure is an ApiResult. */
export async function networkAction(payload: Record<string, unknown>): Promise<ApiResult> {
  try {
    const res = await fetch("/api/network", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, body };
  } catch {
    return { ok: false, body: { error: "Could not reach the server." } };
  }
}

export async function fetchPeople(): Promise<NetworkPerson[] | null> {
  try {
    const res = await fetch("/api/network", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { people?: NetworkPerson[] };
    return body.people ?? [];
  } catch {
    return null;
  }
}

export const errorOf = (r: ApiResult, fallback: string) => (typeof r.body.error === "string" ? r.body.error : fallback);

/** What the API takes as a person id: the profile URL, or the key for a row without one. */
export const personId = (p: NetworkPerson) => p.linkedin || p.key;
