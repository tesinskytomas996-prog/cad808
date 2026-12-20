import { AlertTriangle, FileUp } from 'lucide-react';

export interface ApproximateBadgeProps {
  readonly reason?: string;
  readonly isDark?: boolean;
  readonly onImportDxf?: () => void;
}

/**
 * Výrazný štítek "PŘIBLIŽNĚ" (KROK 12) s vysvětlením důvodu a odkazem na import DXF.
 */
export function ApproximateBadge({
  reason = 'Komponenta nemá přesný konturový průřez (crossSection.source = "contour"). Hmotnost, tuhost i řezné délky jsou odhadnuty z náhradního obrysu.',
  isDark = true,
  onImportDxf,
}: ApproximateBadgeProps) {
  return (
    <span
      title={reason}
      data-testid="approximate-badge"
      className={`inline-flex items-center gap-1 text-[10px] font-semibold tracking-wide whitespace-nowrap ${
        isDark ? 'text-amber-300' : 'text-amber-800'
      }`}
    >
      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>PŘIBLIŽNĚ</span>
      {onImportDxf && (
        <button
          type="button"
          onClick={onImportDxf}
          className={`ml-0.5 inline-flex cursor-pointer items-center gap-0.5 underline underline-offset-2 ${
            isDark ? 'text-sky-300 hover:text-sky-200' : 'text-blue-700 hover:text-blue-900'
          }`}
        >
          <FileUp className="h-2.5 w-2.5" aria-hidden="true" />
          <span>Import DXF</span>
        </button>
      )}
    </span>
  );
}
