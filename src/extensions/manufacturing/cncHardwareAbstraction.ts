import type { CncControllerDialect } from './fiveAxisPostProcessor';
import {
  createCortizoTwinObstaclesPreset,
  runMultiAxisDigitalTwinCheck,
  type DigitalTwinSceneObstacles,
  type MultiAxisCollisionReport,
} from './multiAxisDigitalTwinGuard';
import { parseGCodeToVerificationSteps } from './ncDigitalTwinVerifier';

/**
 * Hardwarová abstrakční vrstva (HAL) pro 5-osé CNC stroje a kontroléry Cortizo.
 * Odděluje vysokou logiku CAM a postprocesingu od konkrétního fyzického/virtuálního
 * ovladače stroje (Fanuc 31i, Siemens 840D, Heidenhain TNC 640, ISO Generic)
 * a vynucuje před spuštěním bezpečnostní kontrolu digitálního dvojčete.
 */

export interface CncHardwareCapabilities {
  readonly driverId: string;
  readonly dialect: CncControllerDialect;
  readonly supportsRtcp: boolean;
  readonly maxAxes: 3 | 5;
  readonly maxBlockRatePerSec: number;
  readonly interlockVerified: boolean;
}

export type CncControllerProtocol =
  | 'FANUC_FOCAS_TCP'
  | 'SIEMENS_SINUMERIK_OPCUA'
  | 'HEIDENHAIN_LSV2_DNC'
  | 'ISO_RS232_STREAM';

export interface MachineControlProtocolPacket {
  readonly protocol: CncControllerProtocol;
  readonly dialect: CncControllerDialect;
  readonly blockCount: number;
  readonly frameSequenceHex: string;
  readonly payloadFrames: readonly string[];
}

export interface MachineSensorTelemetryFrame {
  readonly timestampIso: string;
  readonly spindleLoadPercent: number;
  readonly spindleTempC: number;
  readonly activeAxisPositionMm: readonly [number, number, number];
  readonly rotaryAnglesDeg: readonly [number, number];
  readonly emergencyStopActive: boolean;
  readonly coolantFlowOk: boolean;
}

export interface CncDriverExecutionReport {
  readonly accepted: boolean;
  readonly driverId: string;
  readonly dialect: CncControllerDialect;
  readonly protocolPacket?: MachineControlProtocolPacket;
  readonly parsedMotionLines: number;
  readonly collisionReport: MultiAxisCollisionReport;
  readonly machineState: 'ready_for_dry_run' | 'blocked_by_safety_guard' | 'completed_virtual_run';
  readonly telemetryMessage_cs: string;
}

export interface CncMachineDriver {
  getCapabilities(): CncHardwareCapabilities;
  translateToProtocol(gcode: string): MachineControlProtocolPacket;
  dryRunProgram(gcode: string, twinScene?: DigitalTwinSceneObstacles): Promise<CncDriverExecutionReport>;
}

const DIALECT_CAPS: Readonly<Record<CncControllerDialect, Omit<CncHardwareCapabilities, 'driverId'>>> = {
  fanuc_31i: {
    dialect: 'fanuc_31i',
    supportsRtcp: true,
    maxAxes: 5,
    maxBlockRatePerSec: 2000,
    interlockVerified: true,
  },
  siemens_840d: {
    dialect: 'siemens_840d',
    supportsRtcp: true,
    maxAxes: 5,
    maxBlockRatePerSec: 2500,
    interlockVerified: true,
  },
  heidenhain_tnc640: {
    dialect: 'heidenhain_tnc640',
    supportsRtcp: true,
    maxAxes: 5,
    maxBlockRatePerSec: 3000,
    interlockVerified: true,
  },
  iso_generic: {
    dialect: 'iso_generic',
    supportsRtcp: false,
    maxAxes: 5,
    maxBlockRatePerSec: 800,
    interlockVerified: true,
  },
};

const DIALECT_TO_PROTOCOL: Readonly<Record<CncControllerDialect, CncControllerProtocol>> = {
  fanuc_31i: 'FANUC_FOCAS_TCP',
  siemens_840d: 'SIEMENS_SINUMERIK_OPCUA',
  heidenhain_tnc640: 'HEIDENHAIN_LSV2_DNC',
  iso_generic: 'ISO_RS232_STREAM',
};

export class VirtualFiveAxisCncDriver implements CncMachineDriver {
  private readonly capabilities: CncHardwareCapabilities;

  constructor(driverId: string, dialect: CncControllerDialect) {
    this.capabilities = {
      driverId,
      ...DIALECT_CAPS[dialect],
    };
  }

  getCapabilities(): CncHardwareCapabilities {
    return this.capabilities;
  }

  translateToProtocol(gcode: string): MachineControlProtocolPacket {
    const protocol = DIALECT_TO_PROTOCOL[this.capabilities.dialect];
    const cleanLines = gcode
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const payloadFrames = cleanLines.map(
      (line, idx) => `[${protocol}#${String(idx + 1).padStart(4, '0')}] ${line}`,
    );
    return {
      protocol,
      dialect: this.capabilities.dialect,
      blockCount: cleanLines.length,
      frameSequenceHex: cleanLines.length.toString(16).padStart(4, '0'),
      payloadFrames,
    };
  }

  async dryRunProgram(
    gcode: string,
    twinScene: DigitalTwinSceneObstacles = createCortizoTwinObstaclesPreset(),
  ): Promise<CncDriverExecutionReport> {
    const protocolPacket = this.translateToProtocol(gcode);
    const steps = parseGCodeToVerificationSteps(gcode);
    const collisionReport = runMultiAxisDigitalTwinCheck(steps, twinScene);

    if (!collisionReport.safeToRun) {
      return {
        accepted: false,
        driverId: this.capabilities.driverId,
        dialect: this.capabilities.dialect,
        protocolPacket,
        parsedMotionLines: steps.length,
        collisionReport,
        machineState: 'blocked_by_safety_guard',
        telemetryMessage_cs: `HAL "${this.capabilities.driverId}" zablokoval spuštění G-kódu: ${collisionReport.summary_cs}`,
      };
    }

    return {
      accepted: true,
      driverId: this.capabilities.driverId,
      dialect: this.capabilities.dialect,
      protocolPacket,
      parsedMotionLines: steps.length,
      collisionReport,
      machineState: 'completed_virtual_run',
      telemetryMessage_cs: `HAL "${this.capabilities.driverId}" (${protocolPacket.protocol}) úspěšně ověřil ${steps.length} bloků na digitálním dvojčeti stroje.`,
    };
  }
}

export class CncHardwareAbstractionLayer {
  private readonly drivers = new Map<CncControllerDialect, CncMachineDriver>();
  private readonly sensorListeners = new Set<(frame: MachineSensorTelemetryFrame) => void>();
  private latestTelemetry: MachineSensorTelemetryFrame | null = null;
  private overloadAlerts = 0;

  constructor() {
    this.registerDriver(new VirtualFiveAxisCncDriver('hal-fanuc-31i', 'fanuc_31i'));
    this.registerDriver(new VirtualFiveAxisCncDriver('hal-siemens-840d', 'siemens_840d'));
    this.registerDriver(new VirtualFiveAxisCncDriver('hal-heidenhain-tnc640', 'heidenhain_tnc640'));
    this.registerDriver(new VirtualFiveAxisCncDriver('hal-iso-generic', 'iso_generic'));
  }

  registerDriver(driver: CncMachineDriver): void {
    this.drivers.set(driver.getCapabilities().dialect, driver);
  }

  getDriver(dialect: CncControllerDialect): CncMachineDriver {
    const d = this.drivers.get(dialect);
    if (!d) {
      throw new Error(`Ovladač pro CNC dialekt "${dialect}" není registrován v HAL.`);
    }
    return d;
  }

  listSupportedDialects(): readonly CncControllerDialect[] {
    return [...this.drivers.keys()];
  }

  translateGcodeToProtocol(
    dialect: CncControllerDialect,
    gcode: string,
  ): MachineControlProtocolPacket {
    return this.getDriver(dialect).translateToProtocol(gcode);
  }

  subscribeSensorFeedback(
    listener: (frame: MachineSensorTelemetryFrame) => void,
  ): () => void {
    this.sensorListeners.add(listener);
    return () => {
      this.sensorListeners.delete(listener);
    };
  }

  /**
   * Obousměrná zpětná vazba ze senzorů CNC stroje (zatížení vřetene, teplota, E-stop).
   */
  ingestMachineSensorFrame(frame: MachineSensorTelemetryFrame): {
    readonly interlockTriggered: boolean;
    readonly diagnostic_cs: string;
  } {
    this.latestTelemetry = frame;
    for (const listener of this.sensorListeners) {
      listener(frame);
    }

    if (frame.emergencyStopActive || !frame.coolantFlowOk || frame.spindleLoadPercent > 92) {
      this.overloadAlerts += 1;
      return {
        interlockTriggered: true,
        diagnostic_cs: frame.emergencyStopActive
          ? 'Nouzové zastavení (E-STOP) aktivováno na stroji.'
          : `Bezpečnostní limit senzoru (vřeteno ${frame.spindleLoadPercent}%, chlazení=${String(frame.coolantFlowOk)}).`,
      };
    }

    return {
      interlockTriggered: false,
      diagnostic_cs: `Senzory stroje v normě (zatížení ${frame.spindleLoadPercent}%, ${frame.spindleTempC} °C).`,
    };
  }

  getLatestSensorTelemetry(): {
    readonly frame: MachineSensorTelemetryFrame | null;
    readonly overloadAlerts: number;
  } {
    return {
      frame: this.latestTelemetry,
      overloadAlerts: this.overloadAlerts,
    };
  }

  async verifyAndSimulateGcode(
    dialect: CncControllerDialect,
    gcode: string,
    twinScene?: DigitalTwinSceneObstacles,
  ): Promise<CncDriverExecutionReport> {
    if (this.latestTelemetry?.emergencyStopActive) {
      const steps = parseGCodeToVerificationSteps(gcode);
      return {
        accepted: false,
        driverId: this.getDriver(dialect).getCapabilities().driverId,
        dialect,
        parsedMotionLines: steps.length,
        collisionReport: runMultiAxisDigitalTwinCheck(steps, twinScene),
        machineState: 'blocked_by_safety_guard',
        telemetryMessage_cs: 'HAL blokuje spuštění programu: na stroji je aktivní senzor E-STOP.',
      };
    }
    return this.getDriver(dialect).dryRunProgram(gcode, twinScene);
  }
}
