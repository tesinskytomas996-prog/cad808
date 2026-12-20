# Cortizo Parametric CAD/CAM/BIM — Kompletní inventář funkcí a modulů

Tento dokument představuje podrobný přehled všech komponent, funkcí, výpočetních jader a exportních formátů obsažených v aplikaci Cortizo CAD.

---

## 1. Architektura a vrstvy (Architecture & Isolation)
- **Modulární struktura**: Přísné oddělení vrstev `src/data` (datová schémata, katalogy), `src/kernel` (OpenCascade.js B-Rep, profilová analýza, polovinové hrany), `src/render` (Three.js 3D viewport, shader materiály, osvětlení), `src/app` (Zustand store, command pattern, UI komponenty) a `src/extensions` (výrobní optimalizace, solver, NC g-kód).
- **Integrita a testování**: Hlídáno automatickým architektonickým testem (`src/architecture.test.ts`) a testovací sadou 79 souborů (290 unit/E2E testů).

## 2. 3D Parametrický Kernel & Geometrický Výpočet
- **Parametrické sestavy**: Rám, křídla, prahy, nadsvětlíky, sloupky, T-spojení, 45° a 90° rohy.
- **Typy uspořádání**: Fixní, Jednokřídlé (O/S/Mikro), Dvoukřídlé, Posuvné, Fix + Křídlo, Trojpolové sestavy, HS-portál (zdvižně-posuvné dveře), Rohové napojení 90°.
- **Doplňky a exteriér**: Venkovní žaluzie s nastavitelným spuštěním, okapnice, stavební otvor s kotvami, síť proti hmyzu (exteriérový rám + síťovina), perforované hliníkové slunolamy s nastavitelným počtem lamel, meziskelní příčky (1×1, 2×1, 2×2).
- **Povrchové úpravy**: Kompletní paleta RAL, eloxované povrchy (E6/EV1) a 3 dřevodekory (Zlatý dub, Ořech, Antracitová bříza) s podporou **Bicolor** (rozdílný interiérový a exteriérový povrch s příplatkem).
- **Zasklení**: Dvojskla, trojskla, protihluneční a akustická skla s výpočtem Ug, tloušťky a hmotnosti.

## 3. Výpočetní fyzika, statika a NZÚ
- **Tepelná fyzika (EN ISO 10077-1)**: Výpočet celkového součinitele prostupu tepla $U_w$, koeficientu rámu $U_f$, skla $U_g$ a lineárního činitele $\Psi_g$, vč. zařazení do energetické třídy (A+ až F).
- **Statická kontrola**: Posouzení zatížení větrem (třídy větru), nosnosti pantů a maximální hmotnosti křídla vůči průhybu a zatížení.
- **Nová zelená úsporám (NZÚ)**: Kalkulace dotace (programy Light, Úvěr, Památky), srovnání starého a nového $U_w$, výpočet roční úspory tepla v kWh a finanční úspory v Kč/rok.

## 4. Výroba, Nářezový plán & Sklad zbytků
- **Globální optimalizace nářezu**: Sdružování všech pozic zakázky podle profilu a povrchu do tyčí **6000 mm** (zohlednění prořezu pily 4 mm, minimální odpad, výpočet využití tyče v %).
- **Sklad odřezků (Remnant Warehouse)**: Ukládání odřezků $\ge 400\text{ mm}$ do lokálního skladu zbytků, automatické párování (Best-Fit) pro další zakázky a úspora nových 6m tyčí.
- **Souhrnná objednávka**: Konsolidovaný kusovník skel pro sklárnu (rozměry, plochy, pozice) a kování/doplňků pro dodavatele.
- **CNC ISO G-kód & Vrtací šablony**: Generování CNC programů (G-kód) pro otvory kliky, odvodnění a panty.

## 5. Klientské nabídky, Skládání a Sdílení
- **Vícepolová zakázka & Archiv**: Správa více zakázek, stavy (Koncept, Odesláno, Schváleno, Ve výrobě, Namontováno, Archiv), filtrování, vyhledávání a statistika obratu (SVG graf).
- **Zálohové faktuře & SPAYD QR platby**: Generování QR kódu pro okamžitou úhradu zálohy přes bankovní aplikaci (český standard SPAYD).
- **Cloud/Base64 URL Sdílení**: Možnost okamžitého exportu zakázky do Base64 odkazu ve schránce nebo JSON souboru.
- **Kompletní výrobní dossier (PDF/Tisk)**: Titulní list, harmonogram (výroba/montáž), rekapitulace cen, nářezový plán, objednávka skel a výrobní štítky s čárovými kódy pro skenery a odvádění výroby.
- **Porovnání variant (A / B)**: Srovnání dvou oken vedle sebe (rozdíl v ceně, $U_w$, hmotnosti a energetické třídě).

## 6. Zabezpečení a Ochrana dat
- **Lokální úložiště (`localStorage`)**: Kompletní data zůstávají bezpečně uložena na zařízení uživatele s podporou exportu a importu JSON záloh.
- **Žádné externí závislosti na AI API**: Všechny výpočty, geometrické transformace a optimalizace běží plně deterministicky přímo v prohlížeči.
