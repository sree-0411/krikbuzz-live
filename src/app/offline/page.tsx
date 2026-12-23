import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Offline · Krikbuzz Live" };

// Shown by the offline helper when the phone has no network and the page asked for
// was never saved. Kept plain so it works with nothing but what is already on the phone.
export default function OfflinePage() {
  return (
    <section className="card" aria-labelledby="offline-heading">
      <h1 id="offline-heading">You are offline</h1>
      <p>
        This page has not been saved on this device yet. Matches you opened before are saved, so you can still read
        their last scorecard.
      </p>
      <p>
        <Link className="btn btn-accent" href="/match/demo">
          Open the demo match
        </Link>
      </p>
      <p className="muted small">Live scores, predictions and chat come back as soon as you are online.</p>
    </section>
  );
}
