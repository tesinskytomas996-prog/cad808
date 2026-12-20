import { describe, it, expect } from 'vitest';
import { CadManager } from './cadManager';

describe('CadManager Controller', () => {
  it('manages connection status and versioning for AutoCAD, Fusion 360, and Cortizo systems', () => {
    const manager = new CadManager();

    const acad = manager.getStatus('autocad');
    expect(acad?.connected).toBe(true);

    const cortizo = manager.getStatus('cortizo');
    expect(cortizo?.connected).toBe(true);

    manager.disconnect('autocad');
    expect(manager.getStatus('autocad')?.connected).toBe(false);

    manager.connect('autocad');
    expect(manager.getStatus('autocad')?.connected).toBe(true);
    expect(manager.getStatus('autocad')?.activeVersion).toBe(2);
  });

  it('exports payloads successfully when connected and throws when disconnected', () => {
    const manager = new CadManager();

    const result = manager.exportPayload('fusion360', { widthMm: 1200, heightMm: 1500 });
    expect(result.success).toBe(true);
    expect(result.target).toBe('fusion360');

    manager.disconnect('fusion360');
    expect(() => manager.exportPayload('fusion360', {})).toThrowError(/not connected/);
  });
});
