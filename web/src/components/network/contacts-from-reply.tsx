"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Handshake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResearchReplyDialog } from "@/components/network/research-reply";
import { newResearchRows, parseHistoryReply, sameCompany } from "@/lib/network-research.mjs";
import type { NetworkPerson } from "@/lib/network-view.mjs";

/**
 * The deep research and contacto prompts also ask Claude where your close and
 * know-them contacts have worked (personal Network extension). This reads that
 * part of a pasted or filed reply and offers the employers it found for review,
 * in the same dialog the Network page uses. Nothing is saved until you press
 * Add there, and added employers still wait for your Confirm.
 */
export function ContactsFromReply({ text, contacts, company }: { text: string; contacts: NetworkPerson[]; company: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const fresh = useMemo(() => (contacts.length && text.trim() ? newResearchRows(parseHistoryReply(text, contacts).rows) : []), [text, contacts]);
  const tied = [...new Set(fresh.filter((r) => sameCompany(r.company, company)).map((r) => r.person.name))];
  const people = new Set(fresh.map((r) => r.person.key)).size;

  if (!fresh.length && !message) return null;
  return (
    <div className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/5 px-4 py-3 text-sm">
      {fresh.length ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1 text-foreground">
            <Handshake aria-hidden="true" className="mr-1.5 inline size-4 align-text-bottom text-sky-700 dark:text-sky-400" />
            Claude found {fresh.length} employer{fresh.length === 1 ? "" : "s"} not on file for {people} of your contacts
            {tied.length ? (
              <>
                , including <span className="font-medium">{tied.join(", ")}</span> at {company}
              </>
            ) : null}
            .
          </p>
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Review and add
          </Button>
        </div>
      ) : null}
      {message ? (
        <p role="status" className="text-xs text-muted">
          {message}
        </p>
      ) : null}
      {open ? (
        <ResearchReplyDialog
          people={contacts}
          initialText={text}
          company={company}
          onClose={() => setOpen(false)}
          onAdded={async (m) => {
            setOpen(false);
            setMessage(`${m} Once confirmed, they count as your connections at that company.`);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
