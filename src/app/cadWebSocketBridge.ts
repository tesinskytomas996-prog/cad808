export interface CadBridgeMessage {
  readonly event: 'sync_geometry' | 'push_gcode' | 'update_params';
  readonly source: 'autocad' | 'fusion360' | 'cortizo-app';
  readonly payload: unknown;
  readonly timestampIso: string;
}

export class CadWebSocketBridge {
  private activeConnections: Set<string> = new Set(['autocad', 'fusion360']);
  private messageLog: CadBridgeMessage[] = [];

  public isConnected(system: string): boolean {
    return this.activeConnections.has(system);
  }

  public toggleConnection(system: string): boolean {
    if (this.activeConnections.has(system)) {
      this.activeConnections.delete(system);
      return false;
    } else {
      this.activeConnections.add(system);
      return true;
    }
  }

  public broadcast(event: CadBridgeMessage['event'], source: CadBridgeMessage['source'], payload: unknown): CadBridgeMessage {
    const msg: CadBridgeMessage = {
      event,
      source,
      payload,
      timestampIso: new Date().toISOString(),
    };
    this.messageLog.unshift(msg);
    if (this.messageLog.length > 50) {
      this.messageLog.pop();
    }
    return msg;
  }

  public getLog(): readonly CadBridgeMessage[] {
    return this.messageLog;
  }
}

export const globalCadWsBridge = new CadWebSocketBridge();
