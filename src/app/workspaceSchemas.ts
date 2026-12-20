import { z } from 'zod';

/**
 * Zod validační schémata pro vstupy v pracovních prostorech Simulace a Výroba (KROK 9).
 * Všechny chybové zprávy jsou srozumitelně česky a nesou kontext jednotek.
 */

export const windowDimensionsSchema = z.object({
  widthMm: z
    .number({ message: 'Šířka musí být číslo (mm).' })
    .finite('Šířka musí být konečné číslo.')
    .min(300, 'Minimální šířka okna je 300 mm.')
    .max(4000, 'Maximální šířka okna je 4000 mm.'),
  heightMm: z
    .number({ message: 'Výška musí být číslo (mm).' })
    .finite('Výška musí být konečné číslo.')
    .min(300, 'Minimální výška okna je 300 mm.')
    .max(3500, 'Maximální výška okna je 3500 mm.'),
  systemCode: z.enum(['COR 2000', 'COR 60', 'COR 70']),
  transomCount: z
    .number({ message: 'Počet příčníků musí být celé číslo.' })
    .int('Počet příčníků musí být celé číslo.')
    .min(0, 'Počet příčníků nesmí být záporný.')
    .max(4, 'Maximální počet příčníků je 4.'),
});

export type WindowDimensionsInput = z.infer<typeof windowDimensionsSchema>;

export const simulationInputSchema = z.object({
  materialId: z.enum(['en-aw-6063-t5', 'en-aw-6060-t66', 'steel-s235'], {
    message: 'Vyberte platný materiál.',
  }),
  fixedSupportRef: z
    .string()
    .trim()
    .min(1, 'Uložení musí odkazovat na platnou plochu nebo hranu.'),
  windPressurePa: z
    .number({ message: 'Tlak větru musí být číslo (Pa).' })
    .finite('Tlak větru musí být konečné číslo.')
    .min(0, 'Tlak větru nesmí být záporný (Pa).')
    .max(10000, 'Maximální hodnota tlaku větru je 10 000 Pa.'),
  windDirX: z.number().finite().min(-1).max(1),
  windDirY: z.number().finite().min(-1).max(1),
  windDirZ: z.number().finite().min(-1).max(1),
  pointForceN: z
    .number({ message: 'Síla musí být číslo (N).' })
    .finite('Síla musí být konečné číslo.')
    .min(0, 'Síla nesmí být záporná (N).')
    .max(50000, 'Maximální bodová síla je 50 000 N.'),
  gravityEnabled: z.boolean(),
  meshElementSizeMm: z
    .number({ message: 'Velikost prvku sítě musí být číslo (mm).' })
    .finite('Velikost prvku musí být konečné číslo.')
    .min(5, 'Minimální velikost prvku sítě je 5 mm.')
    .max(200, 'Maximální velikost prvku sítě je 200 mm.'),
  meshOrder: z.enum(['linear', 'quadratic']),
  deformationScale: z
    .number()
    .finite()
    .min(0, 'Měřítko deformace nesmí být záporné.')
    .max(100, 'Maximální měřítko deformace je 100×.'),
}).superRefine((val, ctx) => {
  const dirLen = Math.hypot(val.windDirX, val.windDirY, val.windDirZ);
  if (dirLen < 1e-3) {
    ctx.addIssue({
      code: 'custom',
      path: ['windDirZ'],
      message: 'Směrový vektor tlaku větru nesmí být nulový.',
    });
  }
});

export type SimulationInputValues = z.infer<typeof simulationInputSchema>;

export const camInputSchema = z
  .object({
    machineId: z.enum(['grblMm', 'linuxCncMm', 'fanucMm']),
    operationKind: z.enum(['contour', 'pocket', 'drill']),
    toolDiameterMm: z
      .number({ message: 'Průměr nástroje musí být číslo (mm).' })
      .finite()
      .positive('Průměr nástroje musí být větší než 0 mm.')
      .max(80, 'Maximální průměr nástroje je 80 mm.'),
    spindleRpm: z
      .number({ message: 'Otáčky musí být číslo (ot/min).' })
      .finite()
      .min(500, 'Minimální otáčky vřetena jsou 500 ot/min.')
      .max(30000, 'Maximální otáčky vřetena jsou 30 000 ot/min.'),
    cutFeedMmMin: z
      .number({ message: 'Pracovní posuv musí být číslo (mm/min).' })
      .finite()
      .positive('Pracovní posuv musí být kladný (mm/min).')
      .max(15000, 'Maximální pracovní posuv je 15 000 mm/min.'),
    plungeFeedMmMin: z
      .number({ message: 'Přísuv Z musí být číslo (mm/min).' })
      .finite()
      .positive('Přísuv v ose Z musí být kladný (mm/min).')
      .max(5000, 'Maximální přísuv Z je 5 000 mm/min.'),
    topZMm: z.number({ message: 'Horní plocha Z musí být číslo (mm).' }).finite(),
    safeZMm: z.number({ message: 'Bezpečná výška Z musí být číslo (mm).' }).finite(),
    targetDepthMm: z
      .number({ message: 'Hloubka musí být číslo (mm).' })
      .finite()
      .positive('Hloubka obrábění musí být kladná (mm).')
      .max(150, 'Maximální hloubka je 150 mm.'),
    stepDownMm: z
      .number({ message: 'Krok Z musí být číslo (mm).' })
      .finite()
      .positive('Hloubkový krok Z musí být kladný (mm).')
      .max(50, 'Maximální hloubkový krok Z je 50 mm.'),
    stepOverRatio: z
      .number({ message: 'Boční krok musí být číslo.' })
      .finite()
      .gt(0.05, 'Boční krok musí být > 0,05.')
      .lte(0.95, 'Boční krok nesmí překročit 0,95 průměru nástroje.'),
    compensation: z.enum(['outside', 'inside', 'center']),
  })
  .superRefine((val, ctx) => {
    if (val.safeZMm <= val.topZMm) {
      ctx.addIssue({
        code: 'custom',
        path: ['safeZMm'],
        message: `Bezpečná výška (${val.safeZMm} mm) musí být striktně nad povrchem obrobku (${val.topZMm} mm).`,
      });
    }
    if (val.stepDownMm > val.targetDepthMm) {
      ctx.addIssue({
        code: 'custom',
        path: ['stepDownMm'],
        message: 'Hloubkový krok Z by neměl překročit celkovou hloubku obrábění.',
      });
    }
    if (val.plungeFeedMmMin > val.cutFeedMmMin) {
      ctx.addIssue({
        code: 'custom',
        path: ['plungeFeedMmMin'],
        message: 'Přísuv v ose Z nesmí být vyšší než pracovní posuv.',
      });
    }
  });

export type CamInputValues = z.infer<typeof camInputSchema>;

export type FieldErrorMap = Readonly<Record<string, string>>;

/**
 * Převede výsledek Zod validace na plochou mapu chyb podle názvu pole.
 */
export function collectZodFieldErrors(error: z.ZodError): FieldErrorMap {
  const map: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : '_form';
    if (!map[key]) {
      map[key] = issue.message;
    }
  }
  return map;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`)
    .join(',')}}`;
}

/**
 * Deterministický FNV-1a 32-bit hexadecimální hash revize pro audit a předexportní dialog.
 */
export function computeRevisionHash(payload: unknown): string {
  const input = stableJson(payload);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
