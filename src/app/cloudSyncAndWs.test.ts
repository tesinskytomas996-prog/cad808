import { describe, it, expect } from 'vitest';
import { CloudSyncManager } from './cloudSyncManager';
import { CadWebSocketBridge } from './cadWebSocketBridge';

describe('CloudSyncManager and CadWebSocketBridge', () => {
  it('handles cloud sync session and snapshot pushing', () => {
    const cloud = new CloudSyncManager();
    const session = cloud.getSession();
    expect(session.isOnline).toBe(true);

    const res = cloud.pushOrderCloudSnapshot('P-01', { total: 45000 });
    expect(res.success).toBe(true);
    expect(res.cloudHash).toContain('cloud-P-01');

    cloud.setOnline(false);
    expect(() => cloud.pushOrderCloudSnapshot('P-02', {})).toThrowError(/offline/);
  });

  it('manages WebSocket bridge connections and broadcasts', () => {
    const bridge = new CadWebSocketBridge();
    expect(bridge.isConnected('autocad')).toBe(true);

    bridge.toggleConnection('autocad');
    expect(bridge.isConnected('autocad')).toBe(false);

    const msg = bridge.broadcast('sync_geometry', 'cortizo-app', { width: 1200 });
    expect(msg.event).toBe('sync_geometry');
    expect(bridge.getLog().length).toBe(1);
  });
});
