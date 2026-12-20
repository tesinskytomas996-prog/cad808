import type { ProfileGeometryInput } from '../data/cortizo';
import type { ResolvedCadDocument } from '../data/schema';
import type { KernelBackendKind, PartMeshPacket, SceneMeshPacket } from './meshTypes';
import type { ProfileBuildParams, ProfileMetadata } from './backends/opencascade/profileBuilder';

export interface KernelBuildOptions {
  readonly linearDeflection?: number;
  readonly angularDeflectionDeg?: number;
}

export interface KernelCapabilities {
  readonly backend: KernelBackendKind;
  readonly supportsBooleanOps: boolean;
  readonly supportsBRepExport: boolean;
  readonly description: string;
}

export interface ProfileSceneResult {
  readonly scene: SceneMeshPacket;
  readonly metadata: ProfileMetadata;
}

/**
 * Rozhraní geometrického jádra.
 * Toto je jediné místo v architektuře, které volá OpenCascade.js (B-Rep / WASM).
 */
export interface ICadKernel {
  readonly capabilities: KernelCapabilities;
  init(): Promise<void>;
  buildScene(document: ResolvedCadDocument, options?: KernelBuildOptions): Promise<SceneMeshPacket>;
  exportStep?(document: ResolvedCadDocument): Promise<string>;
  importStep?(stepContent: string, name?: string): Promise<SceneMeshPacket>;
  exportIges?(document: ResolvedCadDocument): Promise<string>;
  buildProfileScene?(
    input: ProfileGeometryInput,
    params: ProfileBuildParams,
  ): Promise<ProfileSceneResult>;
  dispose(): void;
}

export type { PartMeshPacket, ProfileBuildParams, ProfileMetadata };
