import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { buildSpaydString } from '../cortizoNzuAndSpayd';

export interface SpaydQrCodeProps {
  readonly bankAccount: string;
  readonly amountCzk: number;
  readonly variableSymbol: string;
  readonly messageCs?: string;
  readonly dueDateIso?: string;
  readonly sizePx?: number;
}

/**
 * Skutečně skenovatelný QR kód standardu SPAYD (ISO/IEC 18004) generovaný čistě lokálně přes knihovnu `qrcode`.
 */
export function SpaydQrCode({
  bankAccount,
  amountCzk,
  variableSymbol,
  messageCs,
  dueDateIso,
  sizePx = 112,
}: SpaydQrCodeProps) {
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [renderError, setRenderError] = useState<string | null>(null);

  const spaydResult = useMemo(
    () =>
      buildSpaydString({
        bankAccount,
        amountCzk,
        variableSymbol,
        messageCs,
        dueDateIso,
      }),
    [bankAccount, amountCzk, variableSymbol, messageCs, dueDateIso],
  );

  useEffect(() => {
    if (!spaydResult.ok) {
      setSvgMarkup('');
      setRenderError(spaydResult.errorCs);
      return;
    }
    let cancelled = false;
    void QRCode.toString(spaydResult.spayd, {
      type: 'svg',
      margin: 1,
      width: sizePx,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((svg) => {
        if (!cancelled) {
          setSvgMarkup(svg);
          setRenderError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSvgMarkup('');
          setRenderError('QR kód se nepodařilo vygenerovat.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [spaydResult, sizePx]);

  if (!spaydResult.ok || renderError) {
    return (
      <div
        className="flex items-center justify-center rounded border border-dashed border-amber-500/50 bg-amber-50 p-2 text-center text-[10px] text-amber-800"
        style={{ width: sizePx, height: sizePx }}
      >
        {renderError ?? 'Neplatný účet'}
      </div>
    );
  }

  // SVG generuje důvěryhodná knihovna qrcode lokálně z validovaného SPAYD řetězce
  const dataUri = svgMarkup ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}` : '';

  return (
    <div className="flex flex-col items-center gap-1 shrink-0">
      <div
        className="overflow-hidden rounded border border-slate-300 bg-white p-1"
        style={{ width: sizePx + 8, height: sizePx + 8 }}
        title={`SPAYD: ${spaydResult.spayd}`}
      >
        {dataUri ? (
          <img
            src={dataUri}
            alt="QR Platba SPAYD"
            width={sizePx}
            height={sizePx}
            className="block h-full w-full"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-[9px] text-slate-400">
            QR…
          </div>
        )}
      </div>
      <span className="font-mono text-[9px] opacity-70">QR Platba (SPAYD)</span>
    </div>
  );
}
