# PROJECT_STATE.md — Parametric CAD Engine

Aktuální a pravdivý stav repozitáře (aktualizováno po revizi projektu a dokončení kroků jádra, sestav, výměny formátů i profilů).

## 1. Hotové a ověřené moduly

| Vrstva | Modul / soubor | Stav | Co je skutečně implementováno |
|---|---|---|---|
| `src/data` | `types.ts`, `schema.ts`, `errors.ts`, `migrations.ts`, `loader.ts` | **Hotové** | Zod schéma v2 (`box`, `cylinder`, `sphere`, `extrude`, `revolve`, `boolean`, `fillet`, `chamfer`, `shell`), `enabled` příznak, migrace v1 → v2, čitelné české chyby. |
| `src/data` | `expressions.ts`, `dependencyGraph.ts` | **Hotové** | Bezpečný rekurzivní parser výrazů bez `eval()` / `new Function()`, topologické řazení pojmenovaných parametrů, graf závislostí, detekce cyklů (`a → b → c → a`). |
| `src/data` | `featureHistory.ts` | **Hotové** | Zapnutí/vypnutí prvku, validace a změna pořadí prvků, podpis prvku a výpočet `dirtyFromIndex` pro inkrementální cache. |
| `src/data/adapters` | `stl.ts`, `obj.ts`, `dxf.ts`, `dxfContourImport.ts`, `svg.ts`, `step.ts`, `iges.ts` | **Hotové** | STL (ASCII + Binary import/export), OBJ (import/export), DXF (export 2D průmětů + import uzavřených 2D kontur `LINE`/`ARC`/`CIRCLE`/`LWPOLYLINE`/`POLYLINE` s `bulge`, rozdělení vnějšího obrysu a dutin, kontrola uzavřenosti/samoprotínání, přiřazení kódem z vrstvy/souboru, odstranění `approximate`, přesné porovnání plochy vs hmotnost), SVG (export 2D průmětů). STEP/IGES obsahují metadata a validaci hlaviček; B-Rep serializace běží přes OpenCascade.js v kernelu. |
| `src/data/cortizo` | `schema.ts`, `csvParser.ts`, `../verify.ts` | **Hotové (bez CSV souboru v repo)** | Parser českých čísel (`"1 028,70"`), přeskakování 3 titulkových řádků a `CELKEM`, Zod schéma `ProfileRecord`, `CrossSection`, `ProfileGeometryInput` (vč. volitelného `approximate`), plausibilita `A = hmotnost / 2,7`. **Vstupní CSV soubor `Cortizo_profily_COR2000_COR60_COR70.xlsx.csv` nebyl přiložen do workspace.** |
| `src/kernel` | `backends/opencascade/*` | **Hotové** | OpenCascade.js (`2.0.0-beta.b5ff984`) ve Web Workeru, 9 operací v typově bezpečném registru bez `as` (`operationRegistry.ts`), inkrementální cache s uvolňováním `.delete()`, persistentní topologie (`TopTools_IndexedMapOfShape`, sémantické selektory, `GeometricFingerprint`), `edgePolylines`, STEP import/export, IGES export, `profileBuilder.ts` (`contour` úsečky+oblouky+dutiny i `equivalent` dutý obdélník). |
| `src/render` | `cadViewport.ts`, `meshFactory.ts`, `picker.ts`, `highlightLayer.ts`, `materials.ts` | **Hotové** | Three.js on-demand renderer (bez neustálých 60 FPS), `BufferGeometry`, výběr těles, B-Rep ploch i hran (raycasting) + zvýraznění (modrá plocha, oranžová hrana) + vrstva simulace CAM drah nástroje (`setToolpathPreview`). |
| `src/app` | `stores/*`, `ui/AppShell.tsx`, `ui/commandCatalog.ts`, `ui/ViewCube.tsx` (+ předchozí `CadShell.tsx`, `cadController.ts`) | **Hotové** | **KROK 6A**: `AppShell` (CSS Grid, tmavé téma, horní lišta, pás příkazů z `commandCatalog.ts` — `Návrh`, karty `Těleso`/`Plochy`/`Síť`/`Plech`/`Utility`, 7 skupin „připravuje se“, levý `Prohlížeč` s prázdným dokumentem a kostrou `Komentáře`, ViewCube nad Three.js scénou s mřížkou a osami, prostor pro budoucí časovou osu, stavový řádek s `mm`). Nezávislé Zustand story `uiStore.ts` (verzovaný `localStorage`) a `selectionStore.ts`. Předchozí plná vrstva `CadShell`/`cadController` zůstala v repozitáři beze změny. |
| `src/extensions` | `pluginApi.ts`, `constraintSolver2d.ts`, `samplePlugin.ts` | **Hotové** | Plugin API (`PluginManager`, izolovaný `PluginContext`), ukázkový diagnostický plugin, iterativní 2D řešič vazeb (`distance` + `parallel`). |
| `src/extensions/assembly` | `schema.ts`, `solver6dof.ts`, `simulationAndCam.ts`, `windowFrameSample.ts` | **Hotové** | Zod schéma sestav (komponenty, podsestavy, detekce cyklů, vazby `fixed/coincident/parallel/perpendicular/distance/angle/miter/tee`), 6-DOF Levenberg-Marquardt řešič s detekcí konfliktů a nekonvergence, `deriveCuttingList()`, ukázkový 4-profilový okenní rám s 45° rohy a T-spojem. |
| `src/extensions/engine` | `engineCore.ts` | **Hotové** | Jednotné rozhraní `Engine`, `EngineRegistry`, `EngineJobRunner` (fronta, progress, zrušení, verzovaná cache, `ResultProvenance` + `stale`), `EngineKernelPort` a `EngineCommandBus` (enginy nikdy nevolají OCCT ani nezapisují do store přímo). |
| `src/extensions/solver` | `constraintSolverEngine.ts` | **Hotové (Fáze 1)** | `constraintSolverEngine` nad `LevenbergMarquardt6DofSolver`: rozklad grafu vazeb na nezávislé podsystémy, zbývající DOF po komponentách, detekce kolizí (kernel port nebo AABB obálkový proxy), přísná chyba při nekonvergenci, parametrické přepočítání okenního rámu. |
| `src/extensions/cam` | `contracts.ts`, `cuttingList.ts`, `toolpath2d.ts`, `gcodePostProcessor.ts`, `gcodeParser.ts`, `camBackend.ts` | **Hotové / Kontrakt Fáze 2** | `contracts.ts` definuje KROK 7 typy + export CSV cutting listu. Lokální 2D generátor drah/G-kódu a round-trip parser `gcodeParser.ts` používají výhradně neověřené uživatelské parametry. |
| `src/extensions/simulation` | `contracts.ts`, `analyticalBeam.ts` | **Kontrakt + orientační náhled** | `contracts.ts` je serverový FEM kontrakt (Gmsh/CalculiX, `implemented: false`). `analyticalBeam.ts` je čistý Euler–Bernoulli analytický náhled (vždy označený jako `ORIENTAČNÍ`). |
| `src/extensions/manufacturing` | `configuratorRules.ts`, `barOptimization.ts`, `sawAndExport.ts`, `machiningLibrary.ts` | **Hotové (Krok 12)** | Datová pravidla `COR 2000`/`COR 60`/`COR 70`, 1D FFD+repair optimalizace tyčí, jedno-/dvouhlavé pily, CSV/XML šablony s round-trip parsery (`"obecný formát, ověřit pro konkrétní pilu"`), lokální obráběcí prvky. Kontrola kolizí upínek je pouze kontrakt (`implemented: false`). |
| `src/app/state` | `dependencyGraph.ts` | **Hotové (Krok 13)** | Sjednocený DAG (`feature`/`parameter`/`source`/`setup`/`result`), detekce cyklů, obsahově adresované revize, cache `{ revisionHash, setupId, engineVersion, paramsHash }`, návrat, větvení, přerušitelný líný přepočet potomků a šíření `approximate`. |
| `src/data/adapters` (Krok 11 & 14) | `profileSource.ts`, `jsonHttpProfileSource.ts`, `folderProfileSource.ts`, `pdfVectorImport.ts` | **Hotové** | Jednotné rozhraní `ProfileSource`, výpočet průřezových charakteristik (tolerance hmotnosti `±5,0 %`), obecný JSON/HTTP adaptér, čtečka složky a PDF vektorový adaptér (`source = "pdf_vector"`, `confidence = "medium"`, přeskakování rastrových stránek). |
| `src/kernel/backends/opencascade` (Krok 11) | `profileSectionExtractor.ts` | **Hotové (ověřený WASM test)** | Extrakce 2D průřezu ze STEP/IGES (`STEPControl_Reader_1`, `IGESControl_Reader_1`, `BRepAlgoAPI_Section_5`) s detekcí osy vysunutí a odmítnutím nevysunutých těles (např. koule). |
| CLI & E2E testy | `scripts/importProfiles.ts`, `src/e2e/windowPipeline.test.ts`, `tests/e2e/krok14RealShapes.test.ts` | **Ověřeno** | `npm run import:profiles`, E2E test KROK 10 i KROK 14 s transparentním výpisem odchylek a stavu dat dodavatele. |
| `profile_pipeline` (16, 16B, 17a) | `models.py`, `allowance_schemas.py`, `catalog_index.py`, `allowance_candidates.py`, `allowance_parsers.py`, `allowance_review.py` | **Hotové (4/4 unittest OK)** | Validace profilů, karanténa, textový index katalogu (`pageCoverageRatio`, `damagedPageRatio`), extrakce a normalizace kandidátů vůlí s `sourceExcerpt`, CSV parser (`needs_review`), revizní workflow se striktním zákazem automatického schvalování (`AutoApprovalForbiddenError`). |
| `src/data/allowances`, `slots/`, `systems/`, `families/` (17A, 17a, 17b-a) | `generatedSchemas.ts`, `catalogValidator.ts`, `setValidator.ts`, `resolver.ts`, `stackup.ts`, `rounding.ts`, `completeness.ts`, `reviewWorkflow.ts`, `families/*.yaml`, `systems/*` | **Hotové (36/36 souborů, 128/128 Vitest testů)** | JSON Schema SSOT → Zod generátor, 23 neutrálních slotů v `slots/*.yaml`, 7 rodin v `families/*.yaml`, 7 prázdných pilotních šablon Cortizo v `systems/*` (`null`/`missing`), oddělené fixtury `TEST_*` v `tests/fixtures/`, CLI `allowances:template`, `allowances:import`, `allowances:report`. |

## 2. Pouze rozhraní / datové kontrakty (BEZ implementace)

- `src/extensions/simulation/contracts.ts`: **Fáze 3 FEM/Simulace** — typy `Material`, `BoundaryCondition`, `Mesh`, `SimulationModel`, `SimulationResult`, `SimulationServerApiContract` (Gmsh + CalculiX přes serverové API). Povinná funkce `classifySimulationResult` označuje jakýkoli `approximate` průřez jako `"orientacni"` (`complianceClaimAllowed: false`).
- `src/extensions/manufacturing/machiningLibrary.ts`: `ToolClampCollisionCheckContract` (`implemented: false`) — kontrola kolizí upínek a hlavy.
- `src/extensions/cam/contracts.ts`: serverové rozhraní `Tool`, `Stock`, `Toolpath`, `Machine`, `PostProcessor` (`implemented: false`).
- `src/extensions/contracts.ts`: `IAssemblyBackend`, `ISimulationPlugin`.
- `src/extensions/assembly/simulationAndCam.ts`: `SimulationModel`, `BoundaryConditionSpec`, `JointMetadata`, `EN_AW_6063_T5_MATERIAL` (orientační hodnoty k ověření u výrobce), původní datové kontrakty `CamTool`, `CamWorkpiece`, `CamToolpathContract`.
- `src/data/adapters/iges.ts`, `svg.ts`: import není implementován (pouze export).

## 3. Otevřené problémy a známá omezení

1. **Chybějící vstupní soubory dodavatele**: `Cortizo_profily_COR2000_COR60_COR70.xlsx.csv`, `data/profiles`, `data/catalogs` i `data/saw-samples` nejsou v workspace přítomny — testy KROK 10/14 poctivě běží nad explicitně označenými fixturami a vypisují „čeká na vzor od dodavatele“. Data nebyla nijak vymyšlena.
2. **ESLint + TypeScript 7.0.2**: Předinstalovaný `typescript-eslint` nepodporuje TS 7.0.2 (`npm run lint` proto spouští `tsc --noEmit`; hranice vrstev aktivně hlídá `src/architecture.test.ts` ve Vitestu).
3. **B-Rep řezy a kolize sestavy**: `src/extensions/assembly` řeší transformace a cutting list, ale automatické boolean 45°/90° řezy na tělesech sestavy a párová B-Rep detekce kolizí v `src/kernel` zatím nejsou napojeny.
4. **3D Viewport pokročilé prvky**: `TransformControls` gizmo, ortografická/perspektivní kamera a řezová rovina jsou připraveny z hlediska architektury (`gizmoCommand.ts`, `selectionStore.ts`), vizuální widgety v `cadViewport.ts` ještě nejsou zapojeny.
5. **Persistentní topologie**: Sémantické selektory (`selector:outer-top`, `selector:outer-bottom`, `selector:vertical`, `selector:top`) jsou optimalizované pro prizmatická tělesa s osou Y-up; extrémní booleovské změny mohou přeskládat indexy hran.
6. **6-DOF LM řešič**: Numerický Jacobián nemusí konvergovat u silně nelineárních cyklických sestav z daleko vzdáleného počátečního odhadu (vždy vrací `converged: false` + reziduum).

## 4. Seznam klíčových souborů (jednovětý popis)

- `src/architecture.test.ts` — Automaticky ověřuje izolaci importů mezi vrstvami (`data`, `kernel`, `render`, `extensions`, `app`).
- `src/data/types.ts` — Čisté TypeScript typy CAD dokumentu a všech 9 typů prvků.
- `src/data/schema.ts` — Zod validace schématu v2, vyhodnocení výrazů a převod na `ResolvedCadDocument`.
- `src/data/expressions.ts` — Bezpečný parser a evaluátor matematických výrazů bez `eval()`.
- `src/data/dependencyGraph.ts` — Graf závislostí parametrů/prvků, topologické řazení a detekce cyklů.
- `src/data/featureHistory.ts` — Čisté funkce pro zapnutí/vypnutí, změnu pořadí prvků a `dirtyFromIndex` cache.
- `src/data/migrations.ts` — Migrace starého formátu dokumentu v1 → v2.
- `src/data/loader.ts` — Result-typový JSON loader a serializátor s českými chybami.
- `src/data/adapters/stl.ts` — Import a export STL (ASCII i Binary) se zachováním počtu trojúhelníků.
- `src/data/adapters/obj.ts` — Import a export Wavefront OBJ.
- `src/data/adapters/dxf.ts` — Export 2D ortografického průmětu do DXF a metadata adaptéru.
- `src/data/adapters/dxfContourImport.ts` — Import uzavřených 2D DXF kontur (`LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE`/`POLYLINE` s bulge) do `CrossSection` (`source: "contour"`), kontrola uzavřenosti/samoprotínání, přiřazení profilem a porovnání plochy vs hmotnost.
- `src/data/adapters/svg.ts` — Export 2D vektorového průmětu do SVG.
- `src/data/adapters/step.ts` — Validace hlavičky a schopnosti formátu STEP (B-Rep v kernelu).
- `src/data/adapters/iges.ts` — Validace výstupu a schopnosti formátu IGES (export-only).
- `src/data/cortizo/schema.ts` — Zod schémata `ProfileRecord`, `CrossSection` a kontrakt `ProfileGeometryInput`.
- `src/data/cortizo/csvParser.ts` — Parser českých čísel z CSV Cortizo a Result-typový loader.
- `src/data/verify.ts` — CLI ověření reálného CSV souboru Cortizo.
- `src/kernel/meshTypes.ts` — Přenosový kontrakt trojúhelníkových sítí, `faceRanges`, `edges` a `cacheStats`.
- `src/kernel/protocol.ts` — Typované zprávy Web Workeru a sběr transferable bufferů.
- `src/kernel/kernel.worker.ts` — Web Worker hostící instanci `OcctKernel`.
- `src/kernel/kernelClient.ts` — Asynchronní klient hlavního vlákna pro komunikaci s workerem.
- `src/kernel/backends/opencascade/occtKernel.ts` — OpenCascade.js jádro s inkrementální cache, 9 operacemi, STEP/IGES a profily.
- `src/kernel/backends/opencascade/topologicalNaming.ts` — Persistentní identifikace ploch/hran přes `TopTools_IndexedMapOfShape`, sémantické selektory a `GeometricFingerprint`.
- `src/kernel/backends/opencascade/tessellator.ts` — Tessellace B-Rep tvarů na typovaná pole + vzorkování křivek hran.
- `src/kernel/backends/opencascade/ioBridge.ts` — Reálný STEP import/export a IGES export přes virtuální FS v OCCT.
- `src/kernel/backends/opencascade/profileBuilder.ts` — Stavba B-Rep profilů (`contour` s oblouky i `equivalent` dutý obdélník).
- `src/kernel/verify.ts` — CLI ověření B-Rep profilů Cortizo (hmotnost z objemu vs data).
- `src/kernel/backends/opencascade/ops/*.ts` — Samostatné moduly operací (`box`, `cylinder`, `sphere`, `extrude`, `revolve`, `boolean`, `fillet`, `chamfer`, `shell`).
- `src/render/cadViewport.ts` — Three.js on-demand viewport s kamerou, osvětlením, mřížkou a orbit ovládáním.
- `src/render/meshFactory.ts` — Převod `PartMeshPacket` na `BufferGeometry` a vybíratelné hrany.
- `src/render/picker.ts` — Raycasting nad tělesy, B-Rep plochami i hranami.
- `src/render/highlightLayer.ts` — Překryvné zvýraznění ploch (modrá) a hran (oranžová).
- `src/render/materials.ts` — Sdílené PBR materiály s deterministickou broušenou texturou.
- `src/app/commands.ts` — Generický `CommandHistory` (Undo/Redo).
- `src/app/cadCommands.ts` — Příkazy `ReplaceDocumentCommand`, `ToggleFeatureCommand`, `ReorderFeatureCommand`.
- `src/app/gizmoCommand.ts` — Převod potvrzeného pohybu gizma s přichytáváním k mřížce na undo/redo příkaz.
- `src/app/selectionStore.ts` — Sdílený store výběru, viditelnosti a bodů měření.
- `src/app/workspacePrefs.ts` — Ukládané předvolby tématu (`light`/`dark`), navigace (`fusion`/`autocad`), šířek panelů, přichytávání a jednotek.
- `src/app/cadController.ts` — Řídicí vrstva propojující všechny vrstvy bez Reactu.
- `src/app/stores/uiStore.ts` — Nezávislý Zustand store rozhraní (téma, aktivní karta, šířka/viditelnost panelů, mřížka) s verzovanou perzistencí v `localStorage`.
- `src/app/stores/selectionStore.ts` — Nezávislý Zustand store výběru entit, hoveru a filtru výběru.
- `src/app/ui/commandCatalog.ts` — Datový registr pracovního prostoru `Návrh`, 5 karet a 7 skupin příkazů (`coming-soon`).
- `src/app/ui/AppShell.tsx` — Hlavní shell KROK 6A (CSS Grid, tmavé téma, Prohlížeč, Komentáře, ViewCube, prázdná Three.js scéna).
- `src/app/ui/CadShell.tsx` — Předchozí CAD shell (zachován v repozitáři spolu s `RibbonBar`, `BrowserTree`, `TimelineBar`, `CamPanel`).
- `src/app/ui/RibbonBar.tsx` — Pás karet podle úlohy (`Návrh`, kontextová `Skica`, `Sestava`, `Kontrola`, `Výroba`, `Výkresy`) s Lucide ikonami.
- `src/app/ui/BrowserTree.tsx` — Levý prohlížeč (`Origin`, `Skici`, `Komponenty & prvky` s viditelností a kontextovým menu, `Vazby`).
- `src/app/ui/ViewCube.tsx` — Interaktivní 3D pohledová kostka synchronizovaná s kamerou.
- `src/app/ui/TimelineBar.tsx` — Dolní časová osa prvků s drag-and-drop přeuspořádáním a příkazovou řádkou.
- `src/app/ui/CamPanel.tsx` — Interaktivní CAM panel (cutting list CSV, 2D dráhy, G-kód s varováním, simulace ve viewportu).
- `src/app/ui/DockPanels.tsx` — Panely Parametry, Historie, Profily, I/O, JSON a Pluginy.
- `src/extensions/contracts.ts` — Kontrakty pro `ConstraintSolver`, `Assembly`, `Simulation` a `CAM`.
- `src/extensions/pluginApi.ts` — Plugin API (`PluginManager`, izolovaný `PluginContext`).
- `src/extensions/constraintSolver2d.ts` — Iterativní 2D řešič vazeb (`distance` + `parallel`).
- `src/extensions/samplePlugin.ts` — Ukázkový diagnostický plugin.
- `src/extensions/assembly/schema.ts` — Zod schéma sestav, vazeb (`miter`, `tee`, …) a detekce cyklů.
- `src/extensions/assembly/solver6dof.ts` — 6-DOF Levenberg-Marquardt řešič vazeb sestavy.
- `src/extensions/assembly/simulationAndCam.ts` — EN AW-6063 T5 materiály/BC kontrakty a `deriveCuttingList()`.
- `src/extensions/assembly/windowFrameSample.ts` — Ukázkový okenní rám 4 profilů (45° rohy + T-příčník).
- `src/extensions/cam/cuttingList.ts` — Seskupený cutting list z vazeb sestavy a export do CSV.
- `src/extensions/cam/toolpath2d.ts` — 2D generátor drah nástroje (kontura s kompenzací, kapsa, vrtání) s povinnými uživatelskými parametry.
- `src/extensions/cam/gcodePostProcessor.ts` — Postprocesor pro G-kód s editovatelným profilem stroje (`mm`/`inch`, `grbl`/`fanuc`/`linuxcnc`) a převodem pro viewport.
- `src/extensions/cam/camBackend.ts` — Adaptér `ICamPostProcessorPlugin` pro 2D CAM operace.
- `src/extensions/cam/contracts.ts` — Kontrakty Fáze 2 (`CuttingList`, `Tool`, `Stock`, `Toolpath`, `Machine`, `PostProcessor`) + delegace CSV cutting listu.
- `src/extensions/engine/engineCore.ts` — Jednotné rozhraní `Engine`, `EngineRegistry`, `EngineJobRunner` (fronta, progress, zrušení, cache, `ResultProvenance`).
- `src/extensions/solver/constraintSolverEngine.ts` — Fáze 1 vazební řešič s rozkladem na podsystémy, DOF po komponentách a detekcí kolizí.
- `src/extensions/simulation/contracts.ts` — Kontrakty Fáze 3 FEM (Gmsh/CalculiX API) s pravidlem `approximate → orientacni`.

## 5. Klíčová architektonická rozhodnutí

1. **Přísná izolace vrstev**: OpenCascade.js žije jen v `src/kernel` (Web Worker), Three.js jen v `src/render`, `src/data` je čistý TS/Zod bez grafických závislostí.
2. **OpenCascade.js `2.0.0-beta.b5ff984`**: 64 MB místo 666 MB (`1.1.1`), funkční jak v prohlížečovém workeru, tak v Node/Vitest (`dist/node.js`).
3. **Bezpečné výrazy**: Vlastní recursive-descent parser místo `eval()`.
4. **Inkrementální cache na úrovni `TopoDS_Shape`**: Každý prvek má JSON podpis; při změně se přepočítá jen ocas od `dirtyFromIndex` dál a neplatné tvary se uvolní přes `.delete()`.
5. **Upřímnost ohledně dat a kontraktů**: Chybějící CSV data se nikdy nenahrazují smyšlenými; `approximate` profily vždy nesou zřetelné varování `"NÁHRADNÍ PRŮŘEZ, NEJDE O SKUTEČNÝ TVAR PROFILU"`.
6. **Záchytný bod 2026-12-19 (stav pro navázání)**:
   - **Dokončeno a ověřeno**: Fáze **17a** (komplet vč. Python extrakce/revize, schémat, šablon, CLI a testů) + **17b část a** (definice 7 rodin systémů a validace rolí/spojů/slotů) + odstranění `as unknown as` z `src/kernel/backends/opencascade/operationRegistry.ts`.
   - **Ověření při uložení**: `npx tsc --noEmit` (0 chyb), `npm test -- --run` (36/36 souborů, 128/128 testů), `python3 -m unittest discover -s profile_pipeline/tests -v` (4/4 OK), `npm run allowances:report` (7 pilotních systémů `0 %` / `approximate: true`), `grep -rn "as unknown as\|@ts-ignore\|: any\|TODO" src scripts profile_pipeline` (0 výskytů v kódu).
   - **Kde navázat příště**: **Fáze 17b (části b–d)** — vrstva kování (`src/data/hardware`, `hardware/*.yaml`), párování drážek/kompatibility profil ↔ kování, příprava kování pro výstupy (`hardware_prep`) a import reálných PDF katalogů Cortizo po jejich dodání.
