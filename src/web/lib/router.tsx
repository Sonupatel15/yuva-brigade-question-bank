import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useContext, useLayoutEffect, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";

interface Location {
  path: string;
  query: URLSearchParams;
}

const RouterContext = createContext<Location>({ path: "/", query: new URLSearchParams() });

let blocker: (() => boolean) | null = null;
let nextRouter: ReturnType<typeof useRouter> | undefined;

/** Registers a guard that may cancel navigation (unsaved changes). */
export function setNavigationBlocker(fn: (() => boolean) | null): void {
  blocker = fn;
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (blocker && !blocker()) return;
  if (!nextRouter) throw new Error("Navigation requested before the router was mounted");
  if (opts.replace) nextRouter.replace(to);
  else nextRouter.push(to);
}

export function RouterProvider({ children }: { children: ReactNode }): JSX.Element {
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams();
  useLayoutEffect(() => {
    nextRouter = router;
    return () => { if (nextRouter === router) nextRouter = undefined; };
  }, [router]);
  return <RouterContext.Provider value={{ path, query: new URLSearchParams(query) }}>{children}</RouterContext.Provider>;
}

export function useLocation(): Location {
  return useContext(RouterContext);
}

export function useQueryParam(name: string): string {
  return useLocation().query.get(name) ?? "";
}

/** Updates query parameters without adding history entries. */
export function setQuery(params: Record<string, string | undefined>): void {
  const q = new URLSearchParams(window.location.search);
  for (const [k, v] of Object.entries(params)) {
    if (v) q.set(k, v);
    else q.delete(k);
  }
  const s = q.toString();
  window.history.replaceState(null, "", window.location.pathname + (s ? `?${s}` : ""));
}

export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  const a = path.split("/").filter(Boolean);
  if (p.length !== a.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string };

export function Link({ to, onClick, children, ...rest }: LinkProps): JSX.Element {
  const handle = (e: MouseEvent<HTMLAnchorElement>): void => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || rest.target === "_blank") return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={handle} {...rest}>
      {children}
    </a>
  );
}
