import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Box,
  ChevronDown,
  ChevronRight,
  Compass,
  Eye,
  EyeOff,
  Link2,
  PenTool,
  Trash2,
} from 'lucide-react';
import type { CadFeature } from '../../data/types';
import { isFeatureEnabled } from '../../data/featureHistory';
import { createWindowFrameAssembly } from '../../extensions/assembly/windowFrameSample';

interface BrowserTreeProps {
  readonly theme: 'light' | 'dark';
  readonly documentName: string;
  readonly features: readonly CadFeature[];
  readonly selectedFeatureId: string | null;
  readonly onSelectFeature: (id: string) => void;
  readonly onToggleFeature: (id: string) => void;
  readonly onMoveFeature: (id: string, dir: 'up' | 'down') => void;
  readonly onEnterSketch: () => void;
  readonly onOpenCam: () => void;
}

const SAMPLE_ASM = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });

export function BrowserTree(props: BrowserTreeProps) {
  const [openOrigin, setOpenOrigin] = useState(true);
  const [openSketches, setOpenSketches] = useState(true);
  const [openFeatures, setOpenFeatures] = useState(true);
  const [openConstraints, setOpenConstraints] = useState(false);
  const [contextId, setContextId] = useState<string | null>(null);

  const isDark = props.theme === 'dark';
  const border = isDark ? 'border-slate-700/80' : 'border-slate-200';
  const sectionBtn = `flex w-full cursor-pointer items-center gap-1 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide ${
    isDark ? 'text-slate-300 hover:bg-slate-800/80' : 'text-slate-600 hover:bg-slate-100'
  }`;
  const rowCls = (active: boolean) =>
    `flex items-center justify-between gap-1 rounded px-2 py-1 text-xs cursor-pointer ${
      active
        ? isDark
          ? 'bg-blue-600/30 text-blue-100'
          : 'bg-blue-100 text-blue-950 font-medium'
        : isDark
          ? 'text-slate-200 hover:bg-slate-800'
          : 'text-slate-700 hover:bg-slate-100'
    }`;

  return (
    <aside
      aria-label="Prohlížeč modelu"
      className={`flex h-full flex-col overflow-hidden border-r select-none ${
        isDark ? 'border-slate-700/80 bg-[#181e28] text-slate-200' : 'border-slate-300 bg-[#fafbfc] text-slate-800'
      }`}
    >
      <div className={`flex items-center justify-between border-b px-2.5 py-1.5 text-[11px] font-semibold ${border}`}>
        <span className="truncate">{props.documentName}</span>
        <span className={`text-[10px] font-mono ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
          {props.features.length} prvků
        </span>
      </div>

      <div className="flex-1 overflow-y-auto py-1">
        {/* Origin */}
        <button type="button" onClick={() => setOpenOrigin((v) => !v)} className={sectionBtn}>
          {openOrigin ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Compass className="h-3.5 w-3.5 text-blue-500" />
          <span>Origin</span>
        </button>
        {openOrigin && (
          <div className="pl-5 pr-2 pb-1 text-[11px] space-y-0.5">
            {['Počátek (0, 0, 0)', 'Rovina XY', 'Rovina XZ', 'Rovina YZ'].map((item) => (
              <div key={item} className={`rounded px-1.5 py-0.5 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                {item}
              </div>
            ))}
          </div>
        )}

        {/* Skici */}
        <button type="button" onClick={() => setOpenSketches((v) => !v)} className={sectionBtn}>
          {openSketches ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <PenTool className="h-3.5 w-3.5 text-emerald-500" />
          <span>Skici</span>
        </button>
        {openSketches && (
          <div className="pl-5 pr-2 pb-1">
            <button
              type="button"
              onClick={props.onEnterSketch}
              className={`w-full cursor-pointer rounded px-1.5 py-0.5 text-left text-[11px] ${
                isDark ? 'text-slate-300 hover:bg-slate-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Skica 1 — 2D profil (otevřít)
            </button>
          </div>
        )}

        {/* Komponenty a prvky historie */}
        <button type="button" onClick={() => setOpenFeatures((v) => !v)} className={sectionBtn}>
          {openFeatures ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Box className="h-3.5 w-3.5 text-amber-500" />
          <span>Komponenty &amp; prvky</span>
        </button>
        {openFeatures && (
          <ul className="space-y-0.5 px-1.5 pb-1.5">
            {props.features.map((feat, idx) => {
              const enabled = isFeatureEnabled(feat);
              const selected = props.selectedFeatureId === feat.id;
              return (
                <li
                  key={feat.id}
                  className="relative"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextId(contextId === feat.id ? null : feat.id);
                  }}
                >
                  <div
                    className={rowCls(selected)}
                    onClick={() => {
                      props.onSelectFeature(feat.id);
                      setContextId(null);
                    }}
                  >
                    <span className={`truncate ${enabled ? '' : 'line-through opacity-55'}`}>
                      {idx + 1}. {feat.name}
                    </span>
                    <button
                      type="button"
                      title={enabled ? 'Skrýt / potlačit prvek' : 'Zobrazit / aktivovat prvek'}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onToggleFeature(feat.id);
                      }}
                      className={`shrink-0 cursor-pointer rounded p-0.5 ${isDark ? 'hover:bg-slate-700' : 'hover:bg-slate-200'}`}
                    >
                      {enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5 opacity-55" />}
                    </button>
                  </div>

                  {contextId === feat.id && (
                    <div
                      className={`mt-0.5 ml-3 flex items-center gap-1 rounded border px-1.5 py-1 text-[10px] ${
                        isDark ? 'border-slate-600 bg-slate-800' : 'border-slate-300 bg-white shadow-sm'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          props.onMoveFeature(feat.id, 'up');
                          setContextId(null);
                        }}
                        className="flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 hover:bg-blue-500/20"
                      >
                        <ArrowUp className="h-3 w-3" />
                        Nahoru
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onMoveFeature(feat.id, 'down');
                          setContextId(null);
                        }}
                        className="flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 hover:bg-blue-500/20"
                      >
                        <ArrowDown className="h-3 w-3" />
                        Dolů
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onToggleFeature(feat.id);
                          setContextId(null);
                        }}
                        className="flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 hover:bg-amber-500/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        {enabled ? 'Potlačit' : 'Aktivovat'}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/* Vazby sestavy (Krok 4 + Cutting list Krok 12) */}
        <button type="button" onClick={() => setOpenConstraints((v) => !v)} className={sectionBtn}>
          {openConstraints ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Link2 className="h-3.5 w-3.5 text-purple-500" />
          <span>Vazby ({SAMPLE_ASM.constraints.length})</span>
        </button>
        {openConstraints && (
          <div className="space-y-0.5 px-3 pb-2 text-[10px]">
            {SAMPLE_ASM.constraints.map((c) => (
              <div key={c.id} className={`flex justify-between ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                <span className="truncate font-mono">{c.id}</span>
                <span className="uppercase">{c.kind}</span>
              </div>
            ))}
            <button
              type="button"
              onClick={props.onOpenCam}
              className="mt-1 w-full cursor-pointer rounded border border-blue-500/40 bg-blue-500/10 px-2 py-1 text-center text-[10px] font-medium text-blue-600 hover:bg-blue-500/20"
            >
              Otevřít cutting list →
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
