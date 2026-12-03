import { NetworkView } from "@/components/network/network-view";
import { exportInfo, readNetwork } from "@/lib/network-server";

export const dynamic = "force-dynamic"; // data/network-*.tsv is read fresh per request

export const metadata = { title: "Network" };

export default async function NetworkPage() {
  const { people, error } = await readNetwork();
  return <NetworkView initialPeople={people} initialError={error} exportFile={exportInfo()} />;
}
