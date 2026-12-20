import type { CadDocument } from '../data/schema';
import type { ExtensionMetadata } from './contracts';

/**
 * Izolovaný pohled na model a jádro předávaný pluginům.
 * Pluginy NIKDY nedostávají přímou referenci na OpenCascade.js ani Three.js.
 */
export interface PluginModelSnapshot {
  readonly document: CadDocument;
  readonly resolvedParameters: Readonly<Record<string, number>>;
  readonly partCount: number;
  readonly triangleCount: number;
  readonly totalVolumeMm3: number;
  readonly boundsSizeMm: readonly [number, number, number];
}

export interface PluginKernelFacade {
  getCapabilitiesSummary(): string;
  getLastBuildTimeMs(): number;
}

export interface PluginContext {
  readonly getSnapshot: () => PluginModelSnapshot;
  readonly kernel: PluginKernelFacade;
  readonly requestParameterUpdate?: (paramName: string, value: number) => boolean;
}

export interface PluginRunResult {
  readonly ok: boolean;
  readonly title: string;
  readonly summary: string;
  readonly details: readonly string[];
}

export interface ICadPlugin extends ExtensionMetadata {
  run(context: PluginContext): Promise<PluginRunResult>;
}

/**
 * Správce registrace a spouštění pluginů přes jednotné rozhraní.
 */
export class PluginManager {
  private readonly plugins = new Map<string, ICadPlugin>();

  register(plugin: ICadPlugin): this {
    if (this.plugins.has(plugin.id)) {
      throw new Error(`Plugin s ID "${plugin.id}" je již registrován.`);
    }
    this.plugins.set(plugin.id, plugin);
    return this;
  }

  unregister(pluginId: string): boolean {
    return this.plugins.delete(pluginId);
  }

  get(pluginId: string): ICadPlugin | undefined {
    return this.plugins.get(pluginId);
  }

  list(): readonly ICadPlugin[] {
    return Array.from(this.plugins.values());
  }

  async invoke(pluginId: string, context: PluginContext): Promise<PluginRunResult> {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) {
      throw new Error(`Plugin "${pluginId}" nebyl nalezen.`);
    }
    return plugin.run(context);
  }
}
