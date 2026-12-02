import type { ReactNode } from 'react';

export function Panel({ title, subtitle, actions, children, id }: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="ci-panel rounded-xl border border-line bg-panel/60 p-5">
      <header className="ci-titlebar mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="ci-title text-sm font-semibold tracking-wide text-strong uppercase">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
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
    default: 'border-line-strong bg-raised text-strong hover:bg-raised-strong',
    primary: 'border-accent-500/60 bg-accent-600/80 text-on-fill hover:bg-accent-500',
    danger: 'border-danger-500/60 bg-danger-700/70 text-on-fill hover:bg-danger-600',
  }[variant];
  return (
    <button
      id={id}
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`ci-button ci-button-${variant} rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}
    >
      {children}
    </button>
  );
}

export function Notice({ tone = 'info', children, id }: { tone?: 'info' | 'warn' | 'error'; children: ReactNode; id?: string }) {
  const styles = {
    info: 'border-info-700/50 bg-info-950/40 text-info-200',
    warn: 'border-warn-600/50 bg-warn-950/40 text-warn-200',
    error: 'border-danger-600/60 bg-danger-950/50 text-danger-200',
  }[tone];
  return <div id={id} role={tone === 'error' ? 'alert' : 'status'} className={`ci-tone ci-tone-${tone === 'error' ? 'danger' : tone} rounded-md border px-3 py-2 text-sm ${styles}`}>{children}</div>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-faint" title={hint}>{label}</div>
      <div className="font-mono text-sm text-strong [overflow-wrap:anywhere]">{value}</div>
    </div>
  );
}
