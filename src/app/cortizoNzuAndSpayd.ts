/**
 * Čistě klientský modul pro:
 * 1) Převod českého čísla účtu na IBAN (MOD-97) a tvorbu platebního řetězce SPAYD (QR platba)
 * 2) Výpočet orientační dotace/úvěru Nová zelená úsporám (NZÚ) a ročních úspor tepla
 */

export const NZU_RULES = {
  maxUwWindow: 0.9,
  maxUwDoor: 1.2,
  lightPerM2Czk: 8000,
  lightCapCzk: 250000,
  loanPerM2Czk: 12000,
  heritagePerM2Czk: 18000,
  defaultHeatingDegreeDays: 3400, // průměr ČR (dK/rok)
  defaultHeatingPricePerKwhCzk: 3.4,
  defaultOldUw: 2.6,
} as const;

export type NzuProgramId = 'light' | 'loan' | 'heritage';

export interface NzuCalculationInput {
  readonly areaM2: number;
  readonly uwWPerM2K: number;
  readonly oldUwWPerM2K?: number;
  readonly heatingPricePerKwhCzk?: number;
  readonly program: NzuProgramId;
  readonly isEntranceDoor?: boolean;
}

export interface NzuCalculationResult {
  readonly program: NzuProgramId;
  readonly programLabelCs: string;
  readonly eligible: boolean;
  readonly maxUwAllowed: number;
  readonly ratePerM2Czk: number;
  readonly supportCzk: number;
  readonly capped: boolean;
  readonly annualSavingsKwh: number;
  readonly annualSavingsCzk: number;
  readonly explanationCs: string;
}

export function computeNzuSubsidyAndSavings(
  input: NzuCalculationInput,
): NzuCalculationResult {
  const area = Math.max(0, input.areaM2);
  const maxUwAllowed = input.isEntranceDoor ? NZU_RULES.maxUwDoor : NZU_RULES.maxUwWindow;
  const eligible = area > 0 && input.uwWPerM2K <= maxUwAllowed + 1e-6;

  let programLabelCs = 'NZÚ – Bezúročný úvěr';
  let ratePerM2Czk: number = NZU_RULES.loanPerM2Czk;
  let cap = Number.POSITIVE_INFINITY;

  if (input.program === 'light') {
    programLabelCs = 'NZÚ Light (přímá dotace)';
    ratePerM2Czk = NZU_RULES.lightPerM2Czk;
    cap = NZU_RULES.lightCapCzk;
  } else if (input.program === 'heritage') {
    programLabelCs = 'NZÚ – Památkový objekt';
    ratePerM2Czk = NZU_RULES.heritagePerM2Czk;
  }

  const rawSupport = eligible ? Math.round(area * ratePerM2Czk) : 0;
  const capped = rawSupport > cap;
  const supportCzk = capped ? cap : rawSupport;

  const oldUw = Math.max(input.uwWPerM2K, input.oldUwWPerM2K ?? NZU_RULES.defaultOldUw);
  const deltaUw = Math.max(0, oldUw - input.uwWPerM2K);
  // Q = deltaUw * A * HDD * 24 / 1000 [kWh/rok]
  const annualSavingsKwh = Math.round(
    deltaUw * area * NZU_RULES.defaultHeatingDegreeDays * 0.024,
  );
  const pricePerKwh = Math.max(0.5, input.heatingPricePerKwhCzk ?? NZU_RULES.defaultHeatingPricePerKwhCzk);
  const annualSavingsCzk = Math.round(annualSavingsKwh * pricePerKwh);

  let explanationCs: string;
  if (area <= 0) {
    explanationCs = 'Pro výpočet podpory zadejte alespoň jednu pozici.';
  } else if (!eligible) {
    explanationCs = `Nesplňuje limit Uw ≤ ${maxUwAllowed.toFixed(2)} W/(m²·K) (aktuálně ${input.uwWPerM2K.toFixed(2)}). Zvolte trojsklo nebo hlubší profil.`;
  } else if (input.program === 'light') {
    explanationCs = `Splňuje limit Uw ≤ ${maxUwAllowed.toFixed(2)}. Orientační přímá dotace předem (pro nízkopříjmové domácnosti/seniory)${capped ? ', dosažen strop 250 000 Kč' : ''}.`;
  } else {
    explanationCs = `Splňuje limit Uw ≤ ${maxUwAllowed.toFixed(2)}. Orientační výše podpory formou bezúročného úvěru (úroky hradí stát).`;
  }

  return {
    program: input.program,
    programLabelCs,
    eligible,
    maxUwAllowed,
    ratePerM2Czk,
    supportCzk,
    capped,
    annualSavingsKwh,
    annualSavingsCzk,
    explanationCs,
  };
}

function mod97(numericString: string): number {
  let remainder = 0;
  for (let i = 0; i < numericString.length; i += 1) {
    remainder = (remainder * 10 + Number(numericString[i])) % 97;
  }
  return remainder;
}

/**
 * Převede český formát účtu "[předčíslí-]číslo/kódBanky" nebo již existující CZ IBAN na validní IBAN.
 */
export function convertCzechAccountToIban(
  rawAccount: string,
): { readonly ok: true; readonly iban: string } | { readonly ok: false; readonly errorCs: string } {
  const cleaned = rawAccount.replace(/\s+/g, '').toUpperCase();
  if (!cleaned) {
    return { ok: false, errorCs: 'Bankovní účet není zadán.' };
  }

  if (/^CZ\d{22}$/.test(cleaned)) {
    const rearranged = `${cleaned.slice(4)}1235${cleaned.slice(2, 4)}`;
    if (mod97(rearranged) === 1) {
      return { ok: true, iban: cleaned };
    }
    return { ok: false, errorCs: 'Zadaný CZ IBAN má neplatný kontrolní součet.' };
  }

  const match = cleaned.match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/);
  if (!match) {
    return {
      ok: false,
      errorCs: 'Zadejte účet ve tvaru 123456789/0100 nebo platný CZ IBAN.',
    };
  }

  const prefix = (match[1] ?? '').padStart(6, '0');
  const number = match[2]!.padStart(10, '0');
  const bankCode = match[3]!;
  const bban = `${bankCode}${prefix}${number}`;
  // C = 12, Z = 35
  const check = 98 - mod97(`${bban}123500`);
  const iban = `CZ${String(check).padStart(2, '0')}${bban}`;
  return { ok: true, iban };
}

function sanitizeSpaydText(text: string, maxLen: number): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\*/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, maxLen);
}

export interface SpaydPaymentInput {
  readonly bankAccount: string;
  readonly amountCzk: number;
  readonly variableSymbol: string;
  readonly messageCs?: string;
  readonly dueDateIso?: string;
}

export function buildSpaydString(
  input: SpaydPaymentInput,
): { readonly ok: true; readonly spayd: string; readonly iban: string } | { readonly ok: false; readonly errorCs: string } {
  const ibanRes = convertCzechAccountToIban(input.bankAccount);
  if (!ibanRes.ok) {
    return ibanRes;
  }
  const amount = Math.max(0, Math.round(input.amountCzk * 100) / 100);
  const vs = input.variableSymbol.replace(/\D+/g, '').slice(0, 10);
  const parts = ['SPD*1.0', `ACC:${ibanRes.iban}`];
  if (amount > 0) {
    parts.push(`AM:${amount.toFixed(2)}`);
  }
  parts.push('CC:CZK');
  if (vs) {
    parts.push(`X-VS:${vs}`);
  }
  if (input.dueDateIso && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDateIso)) {
    parts.push(`DT:${input.dueDateIso.replace(/-/g, '')}`);
  }
  if (input.messageCs) {
    const msg = sanitizeSpaydText(input.messageCs, 60);
    if (msg) parts.push(`MSG:${msg}`);
  }
  return {
    ok: true,
    spayd: parts.join('*'),
    iban: ibanRes.iban,
  };
}
