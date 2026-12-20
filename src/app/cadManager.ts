export interface CadConnectionStatus {
  readonly systemName: string;
  readonly connected: boolean;
  readonly lastSyncIso?: string;
  readonly activeVersion: number;
}

export class CadManager {
  private autocadConnection: CadConnectionStatus;
  private fusionConnection: CadConnectionStatus;
  private cortizoConnection: CadConnectionStatus;
  private connections: Map<string, CadConnectionStatus>;

  constructor() {
    this.autocadConnection = {
      systemName: 'AutoCAD DXF/DWG Bridge',
      connected: true,
      activeVersion: 1,
    };
    this.fusionConnection = {
      systemName: 'Autodesk Fusion 360 B-Rep',
      connected: true,
      activeVersion: 1,
    };
    this.cortizoConnection = {
      systemName: 'Cortizo CAM / ISO G-Code',
      connected: true,
      activeVersion: 1,
    };

    this.connections = new Map([
      ['autocad', this.autocadConnection],
      ['fusion360', this.fusionConnection],
      ['cortizo', this.cortizoConnection],
    ]);
  }

  public getStatus(target: string): CadConnectionStatus | undefined {
    return this.connections.get(target);
  }

  public connect(target: string): boolean {
    const st = this.connections.get(target);
    if (!st) return false;
    const updated: CadConnectionStatus = {
      ...st,
      connected: true,
      lastSyncIso: new Date().toISOString(),
      activeVersion: st.activeVersion + 1,
    };
    this.connections.set(target, updated);
    if (target === 'autocad') this.autocadConnection = updated;
    if (target === 'fusion360') this.fusionConnection = updated;
    if (target === 'cortizo') this.cortizoConnection = updated;
    return true;
  }

  public disconnect(target: string): boolean {
    const st = this.connections.get(target);
    if (!st) return false;
    const updated: CadConnectionStatus = { ...st, connected: false };
    this.connections.set(target, updated);
    if (target === 'autocad') this.autocadConnection = updated;
    if (target === 'fusion360') this.fusionConnection = updated;
    if (target === 'cortizo') this.cortizoConnection = updated;
    return true;
  }

  public exportPayload(target: string, payload: unknown): {
    readonly success: boolean;
    readonly target: string;
    readonly timestamp: string;
    readonly data: unknown;
  } {
    const st = this.connections.get(target);
    if (!st || !st.connected) {
      throw new Error(`Target CAD system '${target}' is not connected.`);
    }
    return {
      success: true,
      target,
      timestamp: new Date().toISOString(),
      data: payload,
    };
  }
}

export const globalCadManager = new CadManager();
