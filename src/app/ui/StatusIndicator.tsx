import { AlertTriangle, CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import type { ResultUiStatus } from '../stores/workflowStore';

export interface StatusIndicatorProps {
  readonly status: ResultUiStatus;
  readonly isDark?: boolean;
}

const STATUS_META: Readonly<
  Record<
    ResultUiStatus,
    {
      readonly label: string;
      readonly darkCls: string;
      readonly lightCls: string;
    }
  >
> = {
  idle: {
    label: 'Nespuštěno',
    darkCls: 'text-slate-400',
    lightCls: 'text-slate-600',
  },
  running: {
    label: 'Probíhá',
    darkCls: 'text-sky-300',
    lightCls: 'text-sky-700',
  },
  current: {
    label: 'Aktuální',
    darkCls: 'text-emerald-400',
    lightCls: 'text-emerald-700',
  },
  stale: {
    label: 'Zastaralý',
    darkCls: 'text-amber-300',
    lightCls: 'text-amber-700',
  },
  error: {
    label: 'Chyba',
    darkCls: 'text-rose-400',
    lightCls: 'text-rose-700',
  },
  cancelled: {
    label: 'Zrušeno',
    darkCls: 'text-slate-400',
    lightCls: 'text-slate-600',
  },
};

/**
 * Explicitní textový indikátor stavu výsledku s ikonou (nikdy jen barva).
 */
export function StatusIndicator({ status, isDark = true }: StatusIndicatorProps) {
  const meta = STATUS_META[status];
  const colorCls = isDark ? meta.darkCls : meta.lightCls;

  const renderIcon = () => {
    switch (status) {
      case 'current':
        return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
      case 'stale':
        return <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
      case 'running':
        return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />;
      case 'error':
        return <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
      default:
        return <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    }
  };

  return (
    <span
      data-status={status}
      className={`inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${colorCls}`}
    >
      {renderIcon()}
      <span>{meta.label}</span>
    </span>
  );
}
