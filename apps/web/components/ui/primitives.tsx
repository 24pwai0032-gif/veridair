"use client";

import Link from "next/link";
import {
  cloneElement,
  Component,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  useEffect,
  useId,
  useRef,
} from "react";
import { Icon, type IconName } from "./icons";

export const cx = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(" ");

const BUTTON = {
  primary: "bg-primary text-on-primary hover:bg-primary-hover font-medium",
  secondary: "border bg-surface-2 text-text hover:border-text/40",
  ghost: "text-muted hover:bg-surface-2 hover:text-text",
};
const base =
  "inline-flex h-9 items-center justify-center gap-2 rounded-full px-4 text-sm whitespace-nowrap transition-colors duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-50";

type ButtonProps = ComponentProps<"button"> & { variant?: keyof typeof BUTTON; icon?: IconName };
export function Button({
  variant = "secondary",
  icon,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <button type="button" {...props} className={cx(base, BUTTON[variant], className)}>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  );
}

type LinkProps = ComponentProps<typeof Link> & { variant?: keyof typeof BUTTON; icon?: IconName };
export function ButtonLink({
  variant = "secondary",
  icon,
  className,
  children,
  ...props
}: LinkProps) {
  return (
    <Link {...props} className={cx(base, BUTTON[variant], className)}>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </Link>
  );
}

export function IconButton({
  icon,
  label,
  className,
  ...props
}: ComponentProps<"button"> & { icon: IconName; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cx(
        "text-muted hover:bg-surface-2 hover:text-text inline-flex size-9 items-center justify-center rounded-full transition-colors duration-150 disabled:opacity-50",
        className,
      )}
    >
      <Icon name={icon} />
    </button>
  );
}

const control =
  "h-9 w-full rounded-sm border bg-surface-2 px-3 text-sm text-text placeholder:text-muted disabled:opacity-60";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} className={cx(control, className)} />;
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={cx(control, "pr-7", className)}>
      {children}
    </select>
  );
}

/** A labelled control. The hint is read after the name, not as part of it. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactElement<{ id?: string; "aria-describedby"?: string }>;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      {cloneElement(children, { id, "aria-describedby": hint ? `${id}-hint` : undefined })}
      {hint && (
        <span id={`${id}-hint`} className="text-muted text-xs">
          {hint}
        </span>
      )}
    </div>
  );
}

export function Panel({
  title,
  action,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={cx("glass min-w-0 rounded-md", className)}>
      {title && (
        <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-3 pb-1">
          <h2 className="text-base font-medium">{title}</h2>
          {action}
        </header>
      )}
      <div className={flush ? "overflow-hidden rounded-b-md [&>[role=alert]]:px-5" : "p-5"}>
        <ErrorBoundary>{children}</ErrorBoundary>
      </div>
    </section>
  );
}

export function PageHeader({
  title,
  children,
  lead,
}: {
  title: ReactNode;
  lead?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 pt-2 pb-3 md:pt-6">
      <div className="min-w-0">
        <h1 className="halo text-3xl leading-[1.05] font-light lg:text-4xl">{title}</h1>
        {lead && <p className="halo mt-3 max-w-[58ch] text-base text-balance">{lead}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => (
  <div aria-hidden className={cx("skeleton", className)} />
);

export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid justify-items-start gap-2 py-6">
      <p className="font-medium">{title}</p>
      {children && <p className="text-muted max-w-[60ch]">{children}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function Failure({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div
      role="alert"
      className="alone:glass alone:rounded-md alone:p-5 grid justify-items-start gap-2 py-4"
    >
      <p className="text-danger flex items-center gap-2">
        <Icon name="alert" size={16} /> {error.message}
      </p>
      {retry && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

/** One broken panel must not take the page down with it. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Failure
        error={new Error("This panel couldn't be shown.")}
        retry={() => this.setState({ error: null })}
      />
    );
  }
}

type QueryState<T> = {
  data: T | undefined;
  error: Error | null;
  refetch: () => unknown;
};

/** Skeleton, error or content. Old data stays on screen while new data loads. */
export function Loaded<T>({
  query,
  skeleton,
  children,
}: {
  query: QueryState<T>;
  skeleton: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <Failure error={query.error} retry={() => void query.refetch()} />;
  return <>{skeleton}</>;
}

/** A native dialog: it traps focus, closes on Escape and returns focus by itself. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  className,
  bare,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
  bare?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className={cx(
        "bg-solid w-[min(92vw,460px)] overflow-visible rounded-lg border p-0",
        className,
      )}
    >
      {/* This box scrolls, not the dialog. Cutting everything to round corners is slow to draw. */}
      {open && (
        <div className="max-h-[calc(100dvh-3rem)] overflow-y-auto">
          <header
            className={
              bare ? "sr-only" : "flex items-center justify-between border-b py-2 pr-2 pl-4"
            }
          >
            <h2 id={id} className="text-sm font-medium">
              {title}
            </h2>
            {!bare && <IconButton icon="close" label="Close" onClick={onClose} />}
          </header>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Ask before something is deleted for good. */
export function ConfirmDelete({
  title,
  children,
  onClose,
  onDelete,
}: {
  /** Null keeps it closed. */
  title: string | null;
  children: ReactNode;
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <Dialog open={title !== null} onClose={onClose} title={title ?? ""}>
      <div className="grid gap-4 p-4">
        <p>{children}</p>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Keep it</Button>
          <Button
            variant="primary"
            onClick={() => {
              onDelete();
              onClose();
            }}
          >
            Delete
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

const TONES = {
  neutral: "text-muted",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};
export function Badge({
  tone = "neutral",
  icon,
  children,
}: {
  tone?: keyof typeof TONES;
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <span className={cx("inline-flex items-center gap-1 text-xs whitespace-nowrap", TONES[tone])}>
      {icon && <Icon name={icon} size={14} />}
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; icon?: IconName }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="bg-surface-2 inline-flex rounded-full p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cx(
            "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs transition-colors duration-150",
            option.value === value ? "bg-solid text-text shadow-sm" : "text-muted hover:text-text",
          )}
        >
          {option.icon && <Icon name={option.icon} size={14} />}
          {option.label}
        </button>
      ))}
    </div>
  );
}
