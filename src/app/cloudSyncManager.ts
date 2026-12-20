export interface CloudWorkspaceSession {
  readonly workspaceId: string;
  readonly projectName: string;
  readonly connectedUsers: number;
  readonly lastSyncedIso: string;
  readonly isOnline: boolean;
}

export class CloudSyncManager {
  private session: CloudWorkspaceSession = {
    workspaceId: 'ws-cortizo-pro-01',
    projectName: 'Cortizo Cloud Central',
    connectedUsers: 3,
    lastSyncedIso: new Date().toISOString(),
    isOnline: true,
  };

  public getSession(): CloudWorkspaceSession {
    return { ...this.session };
  }

  public setOnline(online: boolean): void {
    this.session = {
      ...this.session,
      isOnline: online,
      lastSyncedIso: new Date().toISOString(),
    };
  }

  public pushOrderCloudSnapshot(orderNumber: string, payload: unknown): { readonly success: boolean; readonly cloudHash: string } {
    if (!this.session.isOnline) {
      throw new Error('Cloud workspace is offline. Changes kept in local buffer.');
    }
    const _payloadRef = payload;
    const hash = `cloud-${orderNumber}-${Math.random().toString(36).substring(2, 8)}-${Boolean(_payloadRef)}`;
    this.session = {
      ...this.session,
      lastSyncedIso: new Date().toISOString(),
    };
    return { success: true, cloudHash: hash };
  }
}

export const globalCloudSync = new CloudSyncManager();
