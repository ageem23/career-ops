import { NetworkView } from "@/components/network/network-view";
import { exportInfo, readNetwork } from "@/lib/network-server";
import { readDeepResearchUrl } from "@/lib/deep-prompt-server";
import { CLAUDE_DESKTOP_URL } from "@/lib/deep-prompt.mjs";

export const dynamic = "force-dynamic"; // data/network-*.tsv is read fresh per request

export const metadata = { title: "Network" };

export default async function NetworkPage() {
  const { people, error } = await readNetwork();
  // Desktop app by default, like Outreach; deep_research.claude_url in profile.yml overrides it.
  const claudeUrl = readDeepResearchUrl() || CLAUDE_DESKTOP_URL;
  return <NetworkView initialPeople={people} initialError={error} exportFile={exportInfo()} claudeUrl={claudeUrl} />;
}
