import { useCallback, useEffect, useRef, useState } from "react";
import { get, qs } from "./api";
import type { Page } from "./types";

export interface Loadable<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
  setData: (d: T) => void;
}

/** Loads a GET endpoint; reloads when the path changes. */
export function useApi<T>(path: string | null): Loadable<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState<boolean>(path !== null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    setLoading(true);
    get<T>(path)
      .then((d) => {
        if (alive) {
          setData(d);
          setError(undefined);
        }
      })
      .catch((e: unknown) => alive && setError(e))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useCursorPage<T>(endpoint: string, params: Parameters<typeof qs>[0]) {
  const key = endpoint + qs(params);
  const [position, setPosition] = useState({ key, number: 1 });
  const number = position.key === key ? position.number : 1;
  if (position.key !== key) setPosition({ key, number });
  const requestedLimit = Number(params.limit);
  const limit = requestedLimit > 0 && requestedLimit <= 200 ? requestedLimit : 50;
  const cursor = number === 1 ? "" : String((number - 1) * limit);
  const path = endpoint + qs({ ...params, cursor });
  const [result, setResult] = useState<{ path: string; data?: Page<T>; error?: unknown }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    get<Page<T>>(path)
      .then((data) => { if (active) setResult({ path, data }); })
      .catch((error: unknown) => { if (active) setResult({ path, error }); });
    return () => { active = false; };
  }, [path, revision]);
  const current = result?.path === path ? result : undefined;
  const data = current?.data;
  const last = data?.total === undefined ? undefined : Math.max(1, Math.ceil(data.total / limit));
  const goTo = (number: number): void => setPosition({ key, number });
  const reload = (): void => {
    setResult(undefined);
    setRevision((n) => n + 1);
  };
  useEffect(() => {
    if (data?.items.length === 0 && number > 1) {
      setPosition((p) => p.key === key ? { key, number: Math.min(last ?? number - 1, number - 1) } : p);
    }
  }, [data, key, last, number]);
  return {
    data, error: current?.error, loading: !current, reload, cursor,
    setData: (data: Page<T>) => setResult({ path, data }),
    controls: {
      number, last, goTo: last === undefined ? undefined : goTo, busy: !current, hasNext: !!data?.nextCursor,
      previous: () => { if (number > 1) goTo(number - 1); },
      next: () => { if (data?.nextCursor) goTo(number + 1); },
    },
  };
}

export function useListPage<T>(items: readonly T[], size: number) {
  const [index, setIndex] = useState(0);
  const last = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(index, last - 1);
  const hasNext = (current + 1) * size < items.length;
  return {
    items: items.slice(current * size, (current + 1) * size),
    controls: {
      number: current + 1, hasNext, last, goTo: (page: number) => setIndex(page - 1),
      previous: () => setIndex(Math.max(0, current - 1)),
      next: () => { if (hasNext) setIndex(current + 1); },
    },
  };
}

/** Runs fn every ms while the page is visible; stops when the tab is hidden (RM-11). */
export function useVisiblePolling(fn: () => void, ms: number, enabled = true): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = (): void => {
      if (timer === null && document.visibilityState === "visible") timer = setInterval(() => ref.current(), ms);
    };
    const stop = (): void => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVis = (): void => {
      if (document.visibilityState === "visible") {
        ref.current();
        start();
      } else stop();
    };
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ms, enabled]);
}

export function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = (): void => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}
