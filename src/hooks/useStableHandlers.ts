import { useMemo, useRef } from "react";

type Handler = (...args: never[]) => unknown;

/**
 * `handlers` with identities that never change, each still calling the latest function handed in.
 * A memoized child given inline arrows renders again whenever its parent does; given these, it
 * renders only when its data changes. A handler that is absent now stays absent.
 */
export function useStableHandlers<T extends Record<string, Handler | undefined>>(handlers: T): T {
  const latest = useRef(handlers);
  latest.current = handlers;
  const stable = useMemo(() => {
    const out: Record<string, Handler> = {};
    for (const key of Object.keys(handlers)) {
      out[key] = ((...args: never[]) => latest.current[key]?.(...args)) as Handler;
    }
    return out;
    // The keys are fixed by the caller's object literal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const result: Record<string, Handler | undefined> = {};
  for (const key of Object.keys(handlers)) result[key] = handlers[key] ? stable[key] : undefined;
  return result as T;
}
