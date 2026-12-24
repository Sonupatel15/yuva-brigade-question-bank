import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ApiError, errorMessage } from "../lib/api";
import { Icon, type IconName } from "./icons";

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "danger" | "ghost" | "default";
  size?: "sm" | "md";
  icon?: IconName;
  busy?: boolean;
  iconOnly?: boolean;
};

export function Button({ variant = "default", size = "md", icon, busy, iconOnly, children, className, disabled, type, ...rest }: BtnProps): JSX.Element {
  const cls = ["btn", variant !== "default" ? variant : "", size === "sm" ? "sm" : "", iconOnly ? "icon" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <button type={type ?? "button"} className={cls} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> : icon ? <Icon name={icon} size={18} /> : null}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: string; error?: string; children: ReactNode; htmlFor?: string }): JSX.Element {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error ? <span className="hint">{hint}</span> : null}
      {error ? (
        <span className="error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** Labelled input with generated id. */
export function TextField(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  autoComplete?: string;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  min?: number;
  max?: number;
  maxLength?: number;
  step?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}): JSX.Element {
  const id = useId();
  const common = {
    id,
    value: props.value,
    required: props.required,
    placeholder: props.placeholder,
    maxLength: props.maxLength,
    disabled: props.disabled,
    autoFocus: props.autoFocus,
    "aria-invalid": props.error ? true : undefined,
  };
  return (
    <Field label={props.label} hint={props.hint} error={props.error} htmlFor={id}>
      {props.multiline ? (
        <textarea {...common} rows={props.rows ?? 4} onChange={(e) => props.onChange(e.target.value)} />
      ) : (
        <input {...common} type={props.type ?? "text"} autoComplete={props.autoComplete} min={props.min} max={props.max} step={props.step}
          onChange={(e) => props.onChange(e.target.value)} />
      )}
    </Field>
  );
}

export function SelectField<T extends string>(props: { label: string; value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }>; hint?: string; error?: string; disabled?: boolean }): JSX.Element {
  const id = useId();
  return (
    <Field label={props.label} hint={props.hint} error={props.error} htmlFor={id}>
      <select id={id} value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Check({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }): JSX.Element {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function HelpTip({ topic, children }: { topic: string; children: ReactNode }): JSX.Element {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const dismissOnEscape = (event: KeyboardEvent): void => { if (event.key === "Escape") setVisible(false); };
    const dismissOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !tip.current?.contains(event.target)) setVisible(false);
    };
    document.addEventListener("keydown", dismissOnEscape);
    document.addEventListener("pointerdown", dismissOutside);
    return () => {
      document.removeEventListener("keydown", dismissOnEscape);
      document.removeEventListener("pointerdown", dismissOutside);
    };
  }, [visible]);
  return (
    <span className="help-tip" ref={tip}
      onPointerEnter={(event) => { if (event.pointerType === "mouse") setVisible(true); }}
      onPointerLeave={(event) => { if (!event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)) setVisible(false); }}>
      <button type="button" className="help-tip-trigger" aria-label={`Help: ${topic}`} aria-describedby={id}
        onFocus={() => setVisible(true)} onBlur={() => setVisible(false)} onClick={() => setVisible(true)}>
        <Icon name="info" size={18} />
      </button>
      <span id={id} role="tooltip" className="help-tip-message" hidden={!visible}>{children}</span>
    </span>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }>; label: string }): JSX.Element {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ tone = "default", children }: { tone?: "default" | "gray" | "green" | "amber" | "red" | "blue"; children: ReactNode }): JSX.Element {
  return <span className={`badge ${tone === "default" ? "" : tone}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }): JSX.Element {
  const tone: Record<string, "gray" | "green" | "amber" | "red" | "blue" | "default"> = {
    draft: "gray", kept: "blue", finalised: "green", scheduled: "amber", open: "green", closed: "gray", archived: "gray",
    active: "green", pending: "amber", unverified: "amber", locked: "red", disabled: "red", in_progress: "blue",
    submitted: "default", auto_submitted: "amber", graded: "green", committed: "green", validated: "amber", undone: "gray",
    new: "green", duplicate: "gray", duplicate_in_file: "gray", answer_conflict: "red", deleted_match: "amber", invalid: "red", inserted: "green",
  };
  return <Badge tone={tone[status] ?? "default"}>{status.replace(/_/g, " ")}</Badge>;
}

export function Difficulty({ value }: { value: number }): JSX.Element {
  return (
    <span className="diff" title={`Difficulty ${value} of 5`} aria-label={`Difficulty ${value} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={i <= value ? "on" : ""} />
      ))}
    </span>
  );
}

export function Loading({ label = "Loading" }: { label?: string }): JSX.Element {
  return (
    <div className="loading" role="status">
      <span className="spinner" /> {label}...
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }): JSX.Element {
  const forbidden = error instanceof ApiError && error.status === 403;
  const notFound = error instanceof ApiError && error.status === 404;
  return (
    <div className="alert error" role="alert">
      <strong>{forbidden ? "You do not have access to this page." : notFound ? "Not found." : "Could not load this page."}</strong>{" "}
      {!forbidden && !notFound ? errorMessage(error) : null}
      {onRetry && !forbidden && !notFound ? (
        <div style={{ marginTop: 8 }}>
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function Empty({ icon = "list", title, children }: { icon?: IconName; title: string; children?: ReactNode }): JSX.Element {
  return (
    <div className="empty">
      <Icon name={icon} size={40} />
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function PageHead({ title, actions, crumbs }: { title: ReactNode; actions?: ReactNode; crumbs?: ReactNode }): JSX.Element {
  return (
    <>
      {crumbs ? <div className="breadcrumb">{crumbs}</div> : null}
      <div className="page-head">
        <h1>{title}</h1>
        {actions ? <div className="actions">{actions}</div> : null}
      </div>
    </>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: Array<{ value: T; label: string; count?: number }> }): JSX.Element {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}>
          {t.label}
          {t.count !== undefined ? <span className="count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Dialog({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  // Parents usually pass a new onClose function on every render. Keep the latest one in a ref so the
  // effect below runs once per opening and does not move focus back to the first field on each render.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("input, select, textarea, button:not([data-close])");
    first?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") close.current();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      prev?.focus();
    };
  }, []);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header>
          <h2>{title}</h2>
          <Button variant="ghost" iconOnly icon="close" aria-label="Close" data-close onClick={onClose} />
        </header>
        <div className="body">{children}</div>
        {footer ? <footer>{footer}</footer> : null}
      </div>
    </div>
  );
}

// ---------- toasts and confirm ----------

interface ToastItem {
  id: number;
  text: string;
  tone: "info" | "error";
  action?: { label: string; run: () => void };
}

interface UiApi {
  toast: (text: string, opts?: { tone?: "info" | "error"; action?: { label: string; run: () => void }; ms?: number }) => void;
  confirm: (opts: { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
}

const UiContext = createContext<UiApi>({ toast: () => undefined, confirm: async () => false });

export function useUi(): UiApi {
  return useContext(UiContext);
}

export function UiProvider({ children }: { children: ReactNode }): JSX.Element {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{ title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; resolve: (v: boolean) => void } | null>(null);
  const toast = useCallback<UiApi["toast"]>((text, opts = {}) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone: opts.tone ?? "info", action: opts.action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), opts.ms ?? (opts.action ? 10000 : 5000));
  }, []);
  const confirm = useCallback<UiApi["confirm"]>((o) => new Promise<boolean>((resolve) => setConfirmState({ ...o, resolve })), []);
  const close = (v: boolean): void => {
    confirmState?.resolve(v);
    setConfirmState(null);
  };
  return (
    <UiContext.Provider value={{ toast, confirm }}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone === "error" ? "error" : ""}`}>
            <span style={{ flex: 1 }}>{t.text}</span>
            {t.action ? (
              <button
                onClick={() => {
                  t.action?.run();
                  setToasts((x) => x.filter((y) => y.id !== t.id));
                }}
              >
                {t.action.label}
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {confirmState ? (
        <Dialog
          title={confirmState.title}
          onClose={() => close(false)}
          footer={
            <>
              <Button onClick={() => close(false)}>Cancel</Button>
              <Button variant={confirmState.danger ? "danger" : "primary"} className={confirmState.danger ? "solid" : ""} onClick={() => close(true)}>
                {confirmState.confirmLabel ?? "Confirm"}
              </Button>
            </>
          }
        >
          {confirmState.message}
        </Dialog>
      ) : null}
    </UiContext.Provider>
  );
}

/** Shows a list of API field errors or a single message. */
export function FormError({ error }: { error: unknown }): JSX.Element | null {
  if (!error) return null;
  if (error instanceof ApiError && Array.isArray(error.details) && error.details.length > 0) {
    return (
      <div className="alert error" role="alert">
        {error.message}
        <ul>
          {(error.details as Array<{ field?: string; message?: string }>).map((d, i) => (
            <li key={i}>{d.message}</li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="alert error" role="alert">
      {errorMessage(error)}
    </div>
  );
}

export function Pagination({ number, hasNext, busy, previous, next, last, goTo, label = "Pagination" }: {
  number: number; hasNext: boolean; busy?: boolean; previous: () => void; next: () => void; label?: string;
  last?: number; goTo?: (page: number) => void;
}): JSX.Element | null {
  if (number === 1 && !hasNext) return null;
  return (
    <nav className="pagination" aria-label={label}>
      <Button onClick={previous} disabled={number === 1 || busy}>Previous page</Button>
      {last !== undefined && goTo ? (
        <form className="row" onSubmit={(event) => {
          event.preventDefault();
          goTo(Number(new FormData(event.currentTarget).get("page")));
        }}>
          <label>Page <input key={number} name="page" type="number" defaultValue={number} min={1} max={last} step={1} required disabled={busy} /> of {last}</label>
          <Button size="sm" type="submit" disabled={busy}>Go</Button>
        </form>
      ) : <span aria-live="polite">Page {number}</span>}
      <Button onClick={next} disabled={!hasNext || busy}>Next page</Button>
    </nav>
  );
}
