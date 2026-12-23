import type { Metadata } from "next";
import { Suspense } from "react";
import { MatchCentre } from "@/components/MatchCentre";
import { Spinner } from "@/components/ui/Spinner";

export const metadata: Metadata = { title: "Match centre · Krikbuzz Live" };

// The match id is only known when someone opens the page, so it is read inside <Suspense>.
async function Loader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MatchCentre id={id} />;
}

export default function MatchPage(props: PageProps<"/match/[id]">) {
  return (
    <Suspense fallback={<Spinner label="Loading the match…" className="card" />}>
      <Loader params={props.params} />
    </Suspense>
  );
}
