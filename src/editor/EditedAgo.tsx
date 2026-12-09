import { useEffect, useState } from "react";
import { fullStamp, relativeShort } from "../lib/text";

/** "Edited 2m ago", kept current by a tick once a minute; the full date is in its tooltip. */
export function EditedAgo({ ts }: { ts: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const ago = relativeShort(ts);
  const label = ago === "now" ? "Edited just now" : /^\d/.test(ago) ? `Edited ${ago} ago` : `Edited ${ago}`;
  return <span title={fullStamp(ts)}>{label}</span>;
}
