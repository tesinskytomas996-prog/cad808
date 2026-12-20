/**
 * Uzavřená zpětnovazební smyčka adaptivního řízení rychlosti posuvu (Adaptive Feed Control).
 * V reálném čase monitoruje zatížení vřetena (%) a úroveň vibrací / chatter (g),
 * pomocí PI regulátoru upravuje koeficient posuvu (`feedOverridePct`) a v kritických
 * stavech vystavuje výstrahu nebo povel pro bezpečné zastavení posuvu (`feed_hold`).
 */

export interface SpindleTelemetrySample {
  readonly timestampMs: number;
  /** Aktuální zatížení vřetena v procentech jmenovitého momentu (0–200 %). */
  readonly spindleLoadPct: number;
  /** RMS hodnota vibrací vřetena (g). */
  readonly vibrationRmsG: number;
  /** Špičková hodnota vibrací / rázů (g). */
  readonly vibrationPeakG?: number;
  /** Teplota ložiska vřetena (°C). */
  readonly spindleTempC?: number;
  /** Nominálně naplánovaný posuv (mm/min). */
  readonly nominalFeedMmMin: number;
}

export interface AdaptiveFeedControlConfig {
  /** Cílové optimální zatížení vřetena (%). */
  readonly targetLoadPct: number;
  /** Hranice vysokého zatížení, kdy regulátor razantně brzdí posuv (%). */
  readonly maxSafeLoadPct: number;
  /** Nouzový práh přetížení pro feed-hold (%). */
  readonly emergencyLoadPct: number;
  /** Práh vibrací (RMS g), od kterého klesá posuv. */
  readonly vibrationWarnG: number;
  /** Kritický práh vibrací (RMS g) vyvolávající feed-hold. */
  readonly vibrationTripG: number;
  readonly minFeedOverridePct: number;
  readonly maxFeedOverridePct: number;
  readonly kp: number;
  readonly ki: number;
  /** Maximální krok změny override v jednom cyklu (%). */
  readonly maxStepPctPerCycle: number;
}

export const DEFAULT_ALUMINUM_FEED_CONTROL_CONFIG: AdaptiveFeedControlConfig = {
  targetLoadPct: 62,
  maxSafeLoadPct: 88,
  emergencyLoadPct: 115,
  vibrationWarnG: 1.4,
  vibrationTripG: 3.2,
  minFeedOverridePct: 15,
  maxFeedOverridePct: 125,
  kp: 0.45,
  ki: 0.08,
  maxStepPctPerCycle: 12,
};

export type FeedControlMode = 'optimal' | 'load_limiting' | 'chatter_damping' | 'boosting' | 'feed_hold';

export interface FeedControlDecision {
  readonly timestampMs: number;
  readonly mode: FeedControlMode;
  readonly feedOverridePct: number;
  readonly commandedFeedMmMin: number;
  readonly chatterIndex: number;
  readonly alarmMessage_cs?: string;
}

export class AdaptiveFeedControlLoop {
  private readonly config: AdaptiveFeedControlConfig;
  private integralError = 0;
  private currentOverridePct = 100;
  private lastTimestampMs: number | null = null;
  private history: FeedControlDecision[] = [];

  constructor(config: Partial<AdaptiveFeedControlConfig> = {}) {
    this.config = { ...DEFAULT_ALUMINUM_FEED_CONTROL_CONFIG, ...config };
  }

  step(sample: SpindleTelemetrySample): FeedControlDecision {
    const dtS =
      this.lastTimestampMs !== null && sample.timestampMs > this.lastTimestampMs
        ? Math.min(0.5, (sample.timestampMs - this.lastTimestampMs) / 1000)
        : 0.05;
    this.lastTimestampMs = sample.timestampMs;

    const peakG = sample.vibrationPeakG ?? sample.vibrationRmsG * 1.414;
    const chatterIndex = Math.round((sample.vibrationRmsG / Math.max(0.1, this.config.vibrationWarnG)) * 100) / 100;

    // 1. Kritické stavy -> okamžitý feed-hold
    if (sample.spindleLoadPct >= this.config.emergencyLoadPct) {
      this.currentOverridePct = 0;
      const decision: FeedControlDecision = {
        timestampMs: sample.timestampMs,
        mode: 'feed_hold',
        feedOverridePct: 0,
        commandedFeedMmMin: 0,
        chatterIndex,
        alarmMessage_cs: `Nouzové zastavení posuvu: přetížení vřetena (${sample.spindleLoadPct.toFixed(1)} %).`,
      };
      this.record(decision);
      return decision;
    }

    if (sample.vibrationRmsG >= this.config.vibrationTripG || peakG >= this.config.vibrationTripG * 2.1) {
      this.currentOverridePct = 0;
      const decision: FeedControlDecision = {
        timestampMs: sample.timestampMs,
        mode: 'feed_hold',
        feedOverridePct: 0,
        commandedFeedMmMin: 0,
        chatterIndex,
        alarmMessage_cs: `Nouzové zastavení posuvu: kritické vibrace / chvění (${sample.vibrationRmsG.toFixed(2)} g RMS).`,
      };
      this.record(decision);
      return decision;
    }

    // 2. PI regulace podle odchylky zatížení (kladná chyba = máme rezervu -> můžeme zrychlit)
    const loadError = this.config.targetLoadPct - sample.spindleLoadPct;
    this.integralError = Math.max(-60, Math.min(60, this.integralError + loadError * dtS));
    const piDelta = this.config.kp * loadError + this.config.ki * this.integralError;

    let desiredOverride = this.currentOverridePct + piDelta;
    let mode: FeedControlMode = 'optimal';
    let alarmMessage_cs: string | undefined;

    // 3. Tlumení chvění (vibrace mají přednost před zrychlováním)
    if (sample.vibrationRmsG > this.config.vibrationWarnG) {
      const vibExcess =
        (sample.vibrationRmsG - this.config.vibrationWarnG) /
        Math.max(0.1, this.config.vibrationTripG - this.config.vibrationWarnG);
      desiredOverride = Math.min(desiredOverride, Math.max(this.config.minFeedOverridePct, 100 - vibExcess * 65));
      mode = 'chatter_damping';
      alarmMessage_cs = `Zvýšené vibrace (${sample.vibrationRmsG.toFixed(2)} g) — posuv adaptivně snížen.`;
    } else if (sample.spindleLoadPct > this.config.maxSafeLoadPct) {
      desiredOverride = Math.min(desiredOverride, this.currentOverridePct - this.config.maxStepPctPerCycle * 0.9);
      mode = 'load_limiting';
      alarmMessage_cs = `Vysoké zatížení vřetena (${sample.spindleLoadPct.toFixed(1)} %) — omezení posuvu.`;
    } else if (desiredOverride > 103 && sample.spindleLoadPct < this.config.targetLoadPct - 8) {
      mode = 'boosting';
    }

    // 4. Omezení rychlosti změny (slew rate) a saturace do povoleného pásma
    const clampedBase = Math.max(
      this.config.minFeedOverridePct,
      Math.min(this.config.maxFeedOverridePct, desiredOverride),
    );
    const delta = clampedBase - this.currentOverridePct;
    const limitedDelta = Math.max(
      -this.config.maxStepPctPerCycle,
      Math.min(this.config.maxStepPctPerCycle, delta),
    );
    this.currentOverridePct =
      Math.round(
        Math.max(
          this.config.minFeedOverridePct,
          Math.min(this.config.maxFeedOverridePct, this.currentOverridePct + limitedDelta),
        ) * 100,
      ) / 100;

    const decision: FeedControlDecision = {
      timestampMs: sample.timestampMs,
      mode,
      feedOverridePct: this.currentOverridePct,
      commandedFeedMmMin: Math.round((sample.nominalFeedMmMin * this.currentOverridePct) / 100 * 100) / 100,
      chatterIndex,
      alarmMessage_cs,
    };
    this.record(decision);
    return decision;
  }

  getOverridePct(): number {
    return this.currentOverridePct;
  }

  getHistory(): readonly FeedControlDecision[] {
    return this.history;
  }

  reset(): void {
    this.integralError = 0;
    this.currentOverridePct = 100;
    this.lastTimestampMs = null;
    this.history = [];
  }

  private record(decision: FeedControlDecision): void {
    this.history.push(decision);
    if (this.history.length > 500) {
      this.history.shift();
    }
  }
}
