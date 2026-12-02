import type { ReactNode } from 'react';

export function Panel({ title, subtitle, actions, children, id }: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold tracking-wide text-zinc-100 uppercase">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-zinc-400">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function Button({ children, onClick, disabled, variant = 'default', title, id }: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'default' | 'primary' | 'danger';
  title?: string;
  id?: string;
}) {
  const styles = {
    default: 'border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700',
    primary: 'border-violet-500/60 bg-violet-600/80 text-white hover:bg-violet-500',
    danger: 'border-rose-500/60 bg-rose-700/70 text-white hover:bg-rose-600',
  }[variant];
  return (
    <button
      id={id}
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}
    >
      {children}
    </button>
  );
}

export function Notice({ tone = 'info', children, id }: { tone?: 'info' | 'warn' | 'error'; children: ReactNode; id?: string }) {
  const styles = {
    info: 'border-sky-700/50 bg-sky-950/40 text-sky-200',
    warn: 'border-amber-600/50 bg-amber-950/40 text-amber-200',
    error: 'border-rose-600/60 bg-rose-950/50 text-rose-200',
  }[tone];
  return <div id={id} role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md border px-3 py-2 text-sm ${styles}`}>{children}</div>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-zinc-500" title={hint}>{label}</div>
      <div className="truncate font-mono text-sm text-zinc-100" title={typeof value === 'string' ? value : undefined}>{value}</div>
    </div>
  );
}
