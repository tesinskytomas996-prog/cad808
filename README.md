# Parametric CAD Engine

Webový parametrický CAD engine postavený na **TypeScript (strict)**, **Vite**, **React**, **Three.js**, **OpenCascade.js (WASM)**, **Web Workers**, **Zod** a **Vitest**.

## Architektura vrstev

Vrstvy jsou přísně oddělené a jejich hranice hlídá automatický test `src/architecture.test.ts`:

- `src/data` — JSON/CSV loader, Zod validace, migrace `v1 → v2`, bezpečný parser výrazů (bez `eval()`), graf závislostí, formátové adaptéry (STL, OBJ, DXF, SVG, STEP/IGES metadata). Nezná OpenCascade ani Three.js.
- `src/kernel` — Jediné místo, které volá **OpenCascade.js**. Běží ve Web Workeru, obsahuje registr 9 operací (`box`, `cylinder`, `sphere`, `extrude`, `revolve`, `boolean`, `fillet`, `chamfer`, `shell`), inkrementální cache, persistentní topologii, STEP/IGES I/O a stavbu Cortizo profilů (`profileBuilder.ts`).
- `src/render` — On-demand **Three.js** viewport (orbit/zoom/pan, světla, mřížka, výběr těles/ploch/hran raycastingem a zvýraznění). Nezná model ani operace.
- `src/app` — Orchestrace toku `JSON → loader → OCCT Worker → mesh → render`, Command Pattern (Undo/Redo), sdílený `SelectionStore`, tenké React UI.
- `src/extensions` — Plugin API, ukázkový plugin, 2D řešič vazeb (`distance` + `parallel`), sestavy s 6-DOF LM řešičem, cutting list a typové kontrakty pro FEM/CAM.

## Spuštění a testování

```bash
# Instalace závislostí
npm install

# Vývojový server (port 3000)
npm run dev

# Jednotkové a integrační testy (včetně reálného OpenCascade.js WASM)
npm test

# Kontrola typů (strict TS 7)
npm run lint

# Produkční build
npm run build

# CLI ověření reálného CSV katalogu Cortizo (pokud je soubor přiložen)
npx tsx src/data/verify.ts Cortizo_profily_COR2000_COR60_COR70.xlsx.csv
npx tsx src/kernel/verify.ts Cortizo_profily_COR2000_COR60_COR70.xlsx.csv
```

## Známá omezení

- **Vstupní CSV Cortizo**: Soubor `Cortizo_profily_COR2000_COR60_COR70.xlsx.csv` není součástí repozitáře; aplikace nabízí syntetické ukázky a tlačítko pro nahrání vlastního CSV.
- **Náhradní průřezy**: Pokud chybí přesná 2D kontura z DXF, `profileBuilder` odvozuje náhradní dutý obdélník z hmotnosti a povrchu a vždy jej viditelně označuje `"NÁHRADNÍ PRŮŘEZ, NEJDE O SKUTEČNÝ TVAR PROFILU"`.
- **ESLint**: Balíček `typescript-eslint` v aktuální verzi nepodporuje předinstalovaný TypeScript 7.0.2; příkaz `npm run lint` spouští `tsc --noEmit` a hranice vrstev ověřuje `src/architecture.test.ts`.
- **FEM / CAM**: Pouze datové kontrakty a `deriveCuttingList()`; numerické řešiče nejsou implementovány.
