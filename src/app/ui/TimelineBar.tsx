import { useState } from 'react';
import {
  Box,
  Circle,
  Cylinder,
  Layers,
  Minus,
  Move,
  RotateCw,
  Scissors,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { CadFeature } from '../../data/types';
import { isFeatureEnabled } from '../../data/featureHistory';
import { parseCommandLine, suggestCommands } from '../commandLine';

interface TimelineBarProps {
  readonly theme: 'light' | 'dark';
  readonly features: readonly CadFeature[];
  readonly selectedFeatureId: string | null;
  readonly onSelectFeature: (id: string) => void;
  readonly onToggleFeature: (id: string) => void;
  readonly onMoveFeature: (id: string, dir: 'up' | 'down') => void;
  readonly onExecuteCommand: (commandName: string, args: readonly string[]) => string;
}

function FeatureIcon({ kind }: { readonly kind: CadFeature['kind'] }) {
  const cls = 'h-3.5 w-3.5 shrink-0';
  switch (kind) {
    case 'box':
      return <Box className={cls} />;
    case 'cylinder':
      return <Cylinder className={cls} />;
    case 'sphere':
      return <Circle className={cls} />;
    case 'extrude':
      return <Move className={cls} />;
    case 'revolve':
      return <RotateCw className={cls} />;
    case 'boolean':
      return <Scissors className={cls} />;
    case 'fillet':
    case 'chamfer':
      return <Sparkles className={cls} />;
    case 'shell':
      return <Layers className={cls} />;
    default:
      return <Minus className={cls} />;
  }
}

export function TimelineBar(props: TimelineBarProps) {
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [cmdText, setCmdText] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const [cmdFeedback, setCmdFeedback] = useState<string | null>(null);

  const isDark = props.theme === 'dark';
  const shell = isDark
    ? 'border-slate-700/80 bg-[#181e28] text-slate-200'
    : 'border-slate-300 bg-[#f6f8fa] text-slate-800';
  const chip = (enabled: boolean, selected: boolean) =>
    `flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
      selected
        ? 'border-blue-500 bg-blue-600/20 text-blue-600'
        : enabled
          ? isDark
            ? 'border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700'
            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
          : 'border-dashed border-slate-400 opacity-50 line-through'
    }`;

  const suggestions = cmdText.trim().length > 0 ? suggestCommands(cmdText.split(/\s+/)[0] ?? '').slice(0, 4) : [];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = cmdText.trim();
    if (!raw) return;

    setCmdHistory((prev) => [raw, ...prev.slice(0, 29)]);
    setHistoryCursor(-1);
    setCmdText('');

    const parsed = parseCommandLine(raw);
    if (!parsed.ok) {
      setCmdFeedback(parsed.message);
      return;
    }
    const feedback = props.onExecuteCommand(parsed.command.name, parsed.args);
    setCmdFeedback(feedback);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(historyCursor + 1, cmdHistory.length - 1);
      if (next >= 0 && cmdHistory[next] !== undefined) {
        setHistoryCursor(next);
        setCmdText(cmdHistory[next]!);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = historyCursor - 1;
      if (next < 0) {
        setHistoryCursor(-1);
        setCmdText('');
      } else if (cmdHistory[next] !== undefined) {
        setHistoryCursor(next);
        setCmdText(cmdHistory[next]!);
      }
    }
  };

  return (
    <div className={`flex flex-col border-t select-none ${shell}`}>
      {/* Časová osa prvků historie */}
      <div className={`flex items-center gap-1.5 overflow-x-auto border-b px-2.5 py-1.5 ${isDark ? 'border-slate-700/80' : 'border-slate-200'}`}>
        <span className={`mr-1 text-[10px] font-semibold uppercase tracking-wide shrink-0 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
          Osa historie
        </span>
        {props.features.map((feat, idx) => {
          const enabled = isFeatureEnabled(feat);
          const selected = props.selectedFeatureId === feat.id;
          return (
            <button
              key={feat.id}
              type="button"
              draggable
              title={`${feat.name} (${feat.kind}) — dvojklik přepne, přetažení změní pořadí`}
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIdx !== null && dragIdx !== idx) {
                  const moving = props.features[dragIdx];
                  if (moving) {
                    props.onMoveFeature(moving.id, idx < dragIdx ? 'up' : 'down');
                  }
                }
                setDragIdx(null);
              }}
              onClick={() => props.onSelectFeature(feat.id)}
              onDoubleClick={() => props.onToggleFeature(feat.id)}
              className={chip(enabled, selected)}
            >
              <FeatureIcon kind={feat.kind} />
              <span>{feat.name}</span>
            </button>
          );
        })}
      </div>

      {/* Příkazová řádka (napojená na src/app/commandLine.ts) */}
      <form onSubmit={handleSubmit} className="relative flex items-center gap-2 px-2.5 py-1">
        <Terminal className={`h-3.5 w-3.5 shrink-0 ${isDark ? 'text-blue-400' : 'text-blue-600'}`} />
        <input
          type="text"
          value={cmdText}
          onChange={(e) => {
            setCmdText(e.target.value);
            if (cmdFeedback) setCmdFeedback(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Příkazová řádka (např. ZOOM top, UNDO, REDO, EXPORT dxf, HELP)…"
          aria-label="CAD příkazová řádka"
          className={`w-full bg-transparent text-xs font-mono outline-none placeholder:text-slate-400 ${
            isDark ? 'text-slate-100' : 'text-slate-900'
          }`}
        />
        {suggestions.length > 0 && (
          <div className="hidden items-center gap-1 sm:flex shrink-0">
            {suggestions.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => setCmdText(`${s.name} `)}
                className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-mono ${
                  isDark ? 'bg-slate-700 text-slate-200' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        {cmdFeedback && (
          <span className={`max-w-[42%] truncate text-[10px] font-mono shrink-0 ${isDark ? 'text-amber-300' : 'text-slate-600'}`}>
            {cmdFeedback}
          </span>
        )}
      </form>
    </div>
  );
}
