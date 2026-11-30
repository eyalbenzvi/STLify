/**
 * Keep the screen on while `active` is true.
 *
 * A phone that dims and locks mid-calculation suspends the page, and the
 * worker with it: a one-minute job comes back unfinished ten minutes later.
 * The Screen Wake Lock API asks the device not to do that. The lock is
 * dropped by the browser whenever the page is hidden, so it is taken again
 * when the page returns. Where the API is missing this does nothing.
 */

import { useEffect } from "react";

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === "undefined") return;
    const api = (navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!api) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let stopped = false;
    const acquire = (): void => {
      if (stopped || document.visibilityState !== "visible") return;
      api.request("screen").then(
        (s) => {
          if (stopped) void s.release().catch(() => undefined);
          else sentinel = s;
        },
        // Refused (battery saver, permissions policy): carry on without it.
        () => undefined
      );
    };
    acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", acquire);
      void sentinel?.release().catch(() => undefined);
    };
  }, [active]);
}
