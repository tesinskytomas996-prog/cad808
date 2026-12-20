import { useState } from 'react';
import { Package, Plus, CheckCircle2, Search } from 'lucide-react';
import { CortizoProfileCatalogRegistry, type CortizoProfileCatalogTemplate } from '../../extensions/assembly';
import type { CommandDispatcher } from '../sceneTransactionSystem';

interface CortizoCatalogPanelProps {
  readonly isDark: boolean;
  readonly dispatcher: CommandDispatcher | null;
  readonly onInstallProfile: (template: CortizoProfileCatalogTemplate) => void;
}

const catalogRegistry = new CortizoProfileCatalogRegistry();

export function CortizoCatalogPanel({
  isDark,
  dispatcher,
  onInstallProfile,
}: CortizoCatalogPanelProps) {
  const [searchFilter, setSearchFilter] = useState('');
  const [installedIds, setInstalledIds] = useState<readonly string[]>([]);

  const templates = catalogRegistry.listAll().filter(
    (t: CortizoProfileCatalogTemplate) =>
      t.name.toLowerCase().includes(searchFilter.toLowerCase()) ||
      t.code.includes(searchFilter) ||
      t.category.toLowerCase().includes(searchFilter.toLowerCase()),
  );

  const handleInstall = (template: CortizoProfileCatalogTemplate) => {
    if (dispatcher) {
      catalogRegistry.createDagNodeFromTemplate(template.id, dispatcher.model.graph);
    }
    setInstalledIds((prev) => [...prev, template.id]);
    onInstallProfile(template);
  };

  const panelBg = isDark ? 'bg-[#1d232e] text-slate-100 border-[#3a475c]' : 'bg-white text-slate-900 border-slate-300';
  const itemBg = isDark ? 'bg-[#161b23] hover:bg-[#222938] border-[#2c3442]' : 'bg-slate-50 hover:bg-slate-100 border-slate-200';

  return (
    <div className={`flex flex-col h-full rounded border p-3 ${panelBg}`}>
      <div className="flex items-center justify-between border-b pb-2.5 border-slate-500/30">
        <div className="flex items-center gap-2">
          <Package className="h-4 w-4 text-blue-400" />
          <h3 className="text-xs font-semibold">Katalog systémů Cortizo</h3>
        </div>
        <span className="text-[10px] font-mono text-emerald-400">DAG Indexer</span>
      </div>

      <div className="my-2.5 relative">
        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 opacity-50" />
        <input
          type="text"
          placeholder="Hledat systém nebo kód..."
          value={searchFilter}
          onChange={(e) => setSearchFilter(e.target.value)}
          className={`w-full rounded border py-1.5 pl-8 pr-3 text-xs outline-none ${
            isDark ? 'border-[#3a475c] bg-[#12161d] text-slate-100' : 'border-slate-300 bg-white text-slate-900'
          }`}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto space-y-2 pr-1">
        {templates.map((template: CortizoProfileCatalogTemplate) => {
          const isInstalled = installedIds.includes(template.id);
          return (
            <div
              key={template.id}
              className={`flex items-center justify-between rounded border p-2.5 transition-colors ${itemBg}`}
            >
              <div className="min-w-0 pr-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold truncate">{template.name}</span>
                  <span className="rounded bg-blue-600/20 px-1 py-0.5 text-[9px] font-mono text-blue-300">
                    {template.code}
                  </span>
                </div>
                <div className="text-[10px] opacity-70 truncate mt-0.5">
                  {template.category} · hloubka {template.depthMm} mm · {template.weightGPerM} g/m
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleInstall(template)}
                className={`flex shrink-0 cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  isInstalled
                    ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                    : isDark
                      ? 'bg-blue-600 text-white hover:bg-blue-500'
                      : 'bg-blue-600 text-white hover:bg-blue-700'
                }`}
              >
                {isInstalled ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Instalováno</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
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
