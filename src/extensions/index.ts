import { coreCam2DPlugin } from './cam/camBackend';
import { simple2DConstraintSolverPlugin } from './constraintSolver2d';
import type { ExtensionRegistry } from './contracts';
import { PluginManager } from './pluginApi';
import { modelDiagnosticsPlugin } from './samplePlugin';

export * from './contracts';
export * from './pluginApi';
export * from './constraintSolver2d';
export * from './samplePlugin';

/**
 * Výchozí registr rozšíření:
 * - constraintSolvers: obsahuje implementovaný 2D řešič (distance + parallel)
 * - camPostProcessors: obsahuje implementovaný 2D CAM + G-kód postprocesor (uživatelské neověřené parametry)
 * - assemblies, simulations: POUZE kontrakty bez plné B-Rep/FEM implementace
 */
export function createEmptyExtensionRegistry(): ExtensionRegistry {
  return {
    constraintSolvers: [simple2DConstraintSolverPlugin],
    assemblies: [],
    simulations: [],
    camPostProcessors: [coreCam2DPlugin],
  };
}

export function createDefaultPluginManager(): PluginManager {
  return new PluginManager().register(modelDiagnosticsPlugin);
}
