import { useEffect, useState } from "react";
import { tauriApi } from "../api/tauriBridge";
import { firstInRun } from "../lib/firstInRun";

/** This run of DoIT; `undefined` until known, `null` outside the app. */
let run: string | null | undefined;
void tauriApi.launchId().then((id) => {
  run = id;
});
/** Whether the shelves mounting together right now rise; decided when the first of them mounts. */
let batch: boolean | undefined;

/**
 * Whether a shelf mounting now rises in: only the shelves the canvas first shows in a run of DoIT,
 * not on every return to it (its page is rebuilt each time). Until the run is known, none rise.
 */
export function useShelvesRise(): boolean {
  const [rises] = useState(() => {
    if (batch === undefined && run !== undefined) batch = run === null || firstInRun("doit.shelves-risen", run, localStorage);
    return batch ?? false;
  });
  useEffect(() => {
    batch = false;
  }, []);
  return rises;
}
