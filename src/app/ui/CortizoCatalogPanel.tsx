import { useState, type DragEvent } from 'react';
import { Package, Plus, CheckCircle2, Search, GripVertical } from 'lucide-react';
import {
  CORTIZO_CATALOG_DRAG_MIME,
  CortizoProfileCatalogRegistry,
  type CortizoProfileCatalogTemplate,
} from '../cortizoCatalogRegistry';
import type { CommandDispatcher } from '../sceneTransactionSystem';

interface CortizoCatalogPanelProps {
  readonly isDark: boolean;
  readonly dispatcher: CommandDispatcher | null;
  readonly defaultLengthMm?: number;
  readonly onInstallProfile: (template: CortizoProfileCatalogTemplate, bimBodyId?: string) => void;
}

const catalogRegistry = new CortizoProfileCatalogRegistry();

export function CortizoCatalogPanel({
  isDark,
  dispatcher,
  defaultLengthMm = 1200,
  onInstallProfile,
}: CortizoCatalogPanelProps) {
  const [searchFilter, setSearchFilter] = useState('');
  const [installedIds, setInstalledIds] = useState<readonly string[]>([]);

  const templates = catalogRegistry.listAll().filter(
    (t) =>
      t.name.toLowerCase().includes(searchFilter.toLowerCase()) ||
      t.code.includes(searchFilter) ||
      t.category.toLowerCase().includes(searchFilter.toLowerCase()),
  );

  const handleInstall = (template: CortizoProfileCatalogTemplate) => {
    let bimBodyId: string | undefined;
    if (dispatcher) {
      const res = catalogRegistry.instantiateBimStructureInScene(template.id, dispatcher, {
        lengthMm: defaultLengthMm,
      });
      bimBodyId = res.brepBody.bodyId;
    }
    setInstalledIds((prev) => (prev.includes(template.id) ? prev : [...prev, template.id]));
    onInstallProfile(template, bimBodyId);
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>, template: CortizoProfileCatalogTemplate) => {
    e.dataTransfer.setData(CORTIZO_CATALOG_DRAG_MIME, template.id);
    e.dataTransfer.setData('text/plain', template.id);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const panelBg = isDark ? 'bg-[#161b23] text-slate-100 border-[#3a475c]' : 'bg-white text-slate-900 border-slate-300';
  const itemBg = isDark ? 'bg-[#1d232e] hover:bg-[#252d3c] border-[#2c3442]' : 'bg-slate-50 hover:bg-slate-100 border-slate-200';

  return (
    <div className={`flex flex-col rounded border p-2.5 ${panelBg}`}>
      <div className="flex items-center justify-between border-b pb-2 border-slate-500/30">
        <div className="flex items-center gap-1.5">
          <Package className="h-3.5 w-3.5 text-blue-400" />
          <h3 className="text-[11px] font-semibold">Katalog profilů Cortizo</h3>
        </div>
        <span className="text-[9px] font-mono text-emerald-400">Drag → BIM</span>
      </div>

      <div className="my-2 relative">
        <Search className="absolute left-2 top-1.5 h-3 w-3 opacity-50" />
        <input
          type="text"
          placeholder="Hledat systém nebo kód..."
          value={searchFilter}
          onChange={(e) => setSearchFilter(e.target.value)}
          className={`w-full rounded border py-1 pl-6 pr-2 text-[11px] outline-none ${
            isDark ? 'border-[#3a475c] bg-[#12161d] text-slate-100' : 'border-slate-300 bg-white text-slate-900'
          }`}
        />
      </div>

      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
        {templates.map((template) => {
          const isInstalled = installedIds.includes(template.id);
          return (
            <div
              key={template.id}
              draggable
              onDragStart={(e) => handleDragStart(e, template)}
              title="Přetáhněte do viewportu pro automatické vytvoření BIM struktury"
              className={`flex cursor-grab active:cursor-grabbing items-center justify-between rounded border p-2 transition-colors ${itemBg}`}
            >
              <div className="flex min-w-0 items-center gap-1.5 pr-1.5">
                <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-40" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] font-semibold truncate">{template.name}</span>
                    <span className="rounded bg-blue-600/20 px-1 py-0.5 text-[9px] font-mono text-blue-300 shrink-0">
                      {template.code}
                    </span>
                  </div>
                  <div className="text-[9px] opacity-70 truncate mt-0.5">
                    {template.depthMm} mm · {template.weightGPerM} g/m
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleInstall(template)}
                className={`flex shrink-0 cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  isInstalled
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                    : isDark
                      ? 'bg-blue-600 text-white hover:bg-blue-500'
                      : 'bg-blue-600 text-white hover:bg-blue-700'
                }`}
              >
                {isInstalled ? (
                  <>
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    <span>V BIM</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-3 w-3" />
                    <span>Vložit</span>
                  </>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
