# Specifikace podkladů dodavatele profilů / Supplier Technical Data Specification

> Automaticky generováno ze schémat `src/data` (kontrakt v2). Tento soubor neupravujte ručně — spusťte `npm run generate:spec`.
> Auto-generated from `src/data` Zod schemas (contract v2). Do not edit manually — run `npm run generate:spec`.

---

## 1. Tvary profilů (2D/3D CAD soubory) / Profile Geometry Files

### Česky (CS)
- **Pojmenování souborů**: jeden profil = jeden soubor pojmenovaný přesně kódem profilu (např. `COR-6022.dxf` nebo `COR-6022.step`).
- **Formáty**: **DXF ASCII (verze R2000 / AC1015 nebo novější)** nebo **STEP AP214**.
- **Jednotky a měřítko**: výhradně milimetry (`$INSUNITS = 4` v DXF, `SI_UNIT(*,.MILLI.,.METRE.)` v STEP), měřítko **1:1**.
- **Vrstvy v DXF**:
  - Vnější obrys: přesně jedna uzavřená kontura na vrstvě **`OUTER`**.
  - Vnitřní dutiny / komory: každá dutina jako samostatná uzavřená smyčka na vrstvě **`CAVITY`**.
  - Počátek / vztažný bod (volitelné): bod na vrstvě `DATUM`.
  - Referenční plochy řezu a lícování (volitelné): vrstvy s předponou `REF_*` (např. `REF_MITER_OUTER`).
- **Povolené entity**: uzavřené polylinie (`LWPOLYLINE` / `POLYLINE` vč. `bulge`) nebo souvislé úsečky a kruhové oblouky (`LINE`, `ARC`, `CIRCLE`). Kde je to možné, vyhněte se splinům (`SPLINE`).
- **Zákaz nadbytečné grafiky**: ve vrstvách `OUTER` a `CAVITY` nesmí být žádné kóty (`DIMENSION`), šrafy (`HATCH`), texty (`TEXT`, `MTEXT`) ani výkresové rámečky.
- **Jednoznačný počátek**: Levý dolní roh vnější obálky průřezu [0, 0] v rovině XY (osa X doprava přes šířku/hloubku, osa Y nahoru, osa vysunutí Z), pokud není přítomna vrstva DATUM s bodem počátku.

### English (EN)
- **File naming**: strictly one file per profile, named after the profile code (e.g. `COR-6022.dxf` or `COR-6022.step`).
- **Formats**: **DXF ASCII (R2000 / AC1015 or newer)** or **STEP AP214**.
- **Units & scale**: millimeters only (`$INSUNITS = 4` in DXF, `MILLI_METRE` in STEP), **1:1** scale.
- **DXF Layers**:
  - Outer contour: single closed loop on layer **`OUTER`**.
  - Internal cavities/chambers: each cavity as a closed loop on layer **`CAVITY`**.
  - Optional datum origin point on layer `DATUM`; optional cut/mating faces on `REF_*` layers.
- **Allowed entities**: closed polylines (`LWPOLYLINE` / `POLYLINE` with bulge) or connected `LINE`, `ARC`, `CIRCLE` entities. Avoid `SPLINE` where possible.
- **Clean layers**: NO dimensions, hatches, texts, or title blocks on `OUTER` and `CAVITY`.
- **Origin definition**: Bottom-left corner of the outer profile bounding box [0, 0] in XY plane (X right, Y up, extrusion axis Z), unless a dedicated DATUM layer point defines the origin.

---

## 2. Tabulková data katalogu / Tabular Profile Catalog (CSV / XLSX)

Schéma `src/data/profileContract.ts` definuje sekce `metadata` (code, system, type, category, descriptionCs, descriptionEs, note, source, approximate, createdAtIso), `dimensions` (weightGPerM, surfaceDm2PerM, depthMm, ptmMm, outerWidthMm, outerHeightMm, wallThicknessMm, lengthMm, derivedAreaMm2) a `material` (id, category, name, alloy, densityGPerCm3, elasticModulusGPa, yieldStrengthMPa, finish).

| Pole / Field | Český název | English Name | Jednotka | Povinné | Poznámka (CS / EN) |
|---|---|---|---|---|---|
| `code` | Kód profilu | Profile code | text | ANO / YES | Unikátní kód (např. COR-6022, 770297) / Unique profile identifier (e.g. COR-6022, 770297) |
| `system` | Systém | System | text | ANO / YES | Např. COR 2000, COR 60, COR 70 / E.g. COR 2000, COR 60, COR 70 |
| `type` | Typ profilu | Profile type | text | ANO / YES | frame, sash, mullion, transom, glazing_bead… / frame, sash, mullion, transom, glazing_bead… |
| `weightGPerM` | Hmotnost | Linear weight | g/m | ANO / YES | Kladná hodnota pro přejímací kontrolu / Positive value for area×density cross-check |
| `areaMm2` | Plocha průřezu | Cross-section area | mm² | ANO / YES | Obvyklý rozsah [15, 6000] mm² / Plausible range [15, 6000] mm² |
| `perimeterMm` | Obvod | Perimeter | mm | ANO / YES | Celkový obvod včetně vnitřních dutin / Total perimeter including internal cavities |
| `depthMm` | Stavební hloubka | Nominal depth | mm | ANO / YES | Kladný rozměr v ose hloubky / Positive nominal profile depth |
| `ptmMm` | Tepelná přerušení (PTM) | Thermal break (PTM) | mm | Ne / Opt | Šířka polyamidových můstků (≤ depthMm) / Polyamide bar width (must satisfy ≤ depthMm) |
| `alloyTemper` | Slitina a stav | Alloy & temper | text | ANO / YES | Např. EN AW-6063 T5 (materiálový list / EN 755-2) / E.g. EN AW-6063 T5 (per datasheet / EN 755-2) |
| `ixMm4` | Moment setrvačnosti Ix | Second moment Ix | mm⁴ | Ne / Opt | Vůči těžišti průřezu / Relative to section centroid |
| `iyMm4` | Moment setrvačnosti Iy | Second moment Iy | mm⁴ | Ne / Opt | Vůči těžišti průřezu / Relative to section centroid |
| `finishCode` | Kód povrchové úpravy | Surface finish code | text | Ne / Opt | Elox / RAL práškové lakování / Anodized / RAL powder coat code |
| `barLengthMm` | Délka tyče | Stock bar length | mm | ANO / YES | Standardní dodávaná délka (např. 6000 / 6500 mm) / Standard stock bar length (e.g. 6000 / 6500 mm) |

---

## 3. Výrobní podklady pro pilu a obráběcí centrum / Saw & CNC Manufacturing Files

### Česky (CS)
- Dodejte prosím **vzorový importní soubor** pro vaši konkrétní nářezovou pilu (jednohlavou nebo dvouhlavou) a 3–5osé CNC centrum (formát **CSV** nebo **XML**).
- Přiložte popis formátu: kódování (např. UTF-8 / Windows-1250), oddělovač sloupců (`;` nebo `,`), oddělovač desetinných míst (`,` nebo `.`), přesné pořadí a názvy sloupců (příp. XSD / XML tagy) a 2–3 ukázkové řezné plány.
- Dokud vzor nedorazí, systém generuje pouze **obecný CSV/XML formát** s upozorněním *„obecný formát, ověřit pro konkrétní pilu“*.

### English (EN)
- Please provide a **sample import file** accepted by your single/double-head cutting saw and CNC machining center (**CSV** or **XML**).
- Include format documentation: encoding (UTF-8 / CP1250), field delimiter, decimal separator (comma or dot), exact column names/order or XML tag structure, and 2–3 sample cutting jobs.
- Until vendor samples arrive, exports use generic CSV/XML templates marked *"generic format, verify for target saw"*.

---

## 4. Automatická přejímací kritéria / Automated Acceptance Criteria

- **Uzavřenost a platnost topologie**: všechny smyčky na vrstvách `OUTER` a `CAVITY` musí být uzavřené (bez otevřených mezer), bez nulových segmentů a bez samoprotnutí.
- **Vnoření dutin**: všechny smyčky `CAVITY` musí ležet uvnitř vnější kontury `OUTER` a nesmějí se navzájem protínat.
- **Kontrola hmotnosti**: `plocha průřezu [mm²] × 2.7 g/cm³` musí souhlasit s katalogovou hmotností `weightGPerM` v dohodnuté toleranci **±3.0 %**.
  - *Odůvodnění (CS)*: Výchozí přejímací tolerance ±3,0 % vychází z výrobních tolerancí tloušťky stěn hliníkových výlisků dle EN 12020-2. Je uživatelsky nastavitelná a nikdy se automaticky neupravuje pro splnění testů.
  - *Justification (EN)*: Default acceptance tolerance ±3.0% reflects aluminum extrusion wall-thickness tolerances per EN 12020-2. It is user-configurable and is never auto-relaxed to make tests pass.
- **Přejímací CLI příkaz**: `npm run intake -- <cesta-ke-slozce>`

---

## 5. Kontrolní tabulka dodávky podkladů / Delivery Checklist

| Podklad (CS) | Deliverable (EN) | Stav | Poznámka |
|---|---|---|---|
| DXF / STEP výkresy profilů (`data/profiles`) | DXF / STEP profile drawings (`data/profiles`) | **NEDORAZILO** | Složka chybí — aktivní jsou syntetické fixtury pro testy. |
| PDF katalogy (`data/catalogs`) | PDF catalogs (`data/catalogs`) | **NEDORAZILO** | Složka chybí — připraven vektorový adaptér s kalibrací a odmítáním rastrů. |
| Tabulka profilů (`Cortizo_profily_COR2000_COR60_COR70.xlsx.csv`) | Profile spreadsheet (`Cortizo_profily_COR2000_COR60_COR70.xlsx.csv`) | **NEDORAZILO** | Soubor není přiložen — parsovací a validační moduly čekají na vstup. |
| Vzory pro pilu a CNC centrum (`data/saw-samples`) | Saw & CNC center sample files (`data/saw-samples`) | **NEDORAZILO** | Čeká na vzor od dodavatele (aktivní obecný CSV/XML export). |

---

## 6. Šablona e-mailu poptávky / Supplier Request Email Template

### Česky (CS)
```text
Předmět: Poptávka technických podkladů pro parametrický CAD a výrobu (DXF/STEP, katalog, pila)

Dobrý den,

pro automatické zpracování sestav okenních a dveřních systémů a přípravu výrobních dat bychom vás chtěli požádat o následující podklady:

1. 2D řezy profilů ve formátu DXF ASCII (R2000+, jednotky mm, měřítko 1:1) nebo STEP AP214:
   - 1 soubor = 1 profil pojmenovaný přesně kódem profilu (např. COR-6022.dxf),
   - vnější obrys jako uzavřená kontura na vrstvě OUTER, dutiny na vrstvě CAVITY,
   - bez kót, šraf, textů a razítek ve vrstvách OUTER a CAVITY; počátek v levém dolním rohu obálky [0, 0] nebo na vrstvě DATUM.
2. Katalogová tabulka (CSV / XLSX): kód, systém, typ, hmotnost (g/m), plocha (mm²), obvod (mm), hloubka (mm), PTM (mm), slitina a stav (např. EN AW-6063 T5), Ix/Iy, kód povrchové úpravy, délka tyče (mm).
3. Vzorový importní soubor pro vaši nářezovou pilu a CNC centrum (CSV/XML) včetně popisu formátu a příkladu řezného plánu.

Dodaná data automaticky ověříme proti toleranci hmotnosti ±3,0 % (dle EN 12020-2) a vrátíme obratem protokol přejímky.

Děkujeme a přejeme hezký den.
```

### English (EN)
```text
Subject: Technical CAD & Manufacturing Data Request (DXF/STEP Profiles, Catalog Table, Saw Import Sample)

Hello,

To integrate your profile systems into our parametric CAD and CAM workflow, please share the following technical files:

1. Cross-section profiles in DXF ASCII (R2000+, units: mm, 1:1 scale) or STEP AP214:
   - One file per profile named after the profile code (e.g. COR-6022.dxf),
   - Single closed outer loop on layer OUTER, internal cavities on layer CAVITY,
   - No dimensions, hatches, text, or title blocks on geometry layers; unambiguous origin at bottom-left bounding box corner [0, 0] or on layer DATUM.
2. Profile data table (CSV / XLSX): code, system, type, linear weight (g/m), area (mm²), perimeter (mm), nominal depth (mm), thermal break PTM (mm), alloy & temper (e.g. EN AW-6063 T5), Ix/Iy, finish code, bar length (mm).
3. Sample cutting list import file (CSV or XML) for your specific cutting saw and CNC machining center, plus format specification.

All received files will be automatically verified against closed-contour rules and ±3.0% area×density weight tolerance (EN 12020-2).

Best regards.
```
