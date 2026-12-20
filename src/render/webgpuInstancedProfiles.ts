import * as THREE from 'three';

/**
 * WebGPU pipeline pro instanční vykreslování profilů (Instanced Rendering)
 * napojená na data scénového grafu.
 *
 * Architektonická izolace:
 * - Modul sídlí v `src/render` a importuje VÝHRADNĚ `three` (žádné vazby na `data`, `extensions` ani `app`).
 * - Pokud prohlížeč podporuje WebGPU (`navigator.gpu`), připraví nativní WGSL pipeline a storage buffer.
 * - V prostředích bez WebGPU (WebGL prohlížeče, headless testy v Node.js) plynule přejde
 *   na `Three.js InstancedMesh` nebo čistý `headless-buffer-only` režim při zachování
 *   identického balení instančních bufferů (`Float32Array`, 20 floatů na instanci).
 */

export const FLOATS_PER_PROFILE_INSTANCE = 20; // mat4x4<f32> (16) + color/highlight vec4<f32> (4)

export const PROFILE_INSTANCED_WGSL = /* wgsl */ `
struct CameraUniform {
  viewProj : mat4x4<f32>,
  lightDir : vec4<f32>,
};

struct ProfileInstance {
  worldMatrix : mat4x4<f32>,
  tintAndFlags : vec4<f32>, // rgb = barva, a = příznak výběru/dirty (0..1)
};

@group(0) @binding(0) var<uniform> camera : CameraUniform;
@group(0) @binding(1) var<storage, read> instances : array<ProfileInstance>;

struct VertexInput {
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @builtin(instance_index) instanceIndex : u32,
};

struct VertexOutput {
  @builtin(position) clipPosition : vec4<f32>,
  @location(0) worldNormal : vec3<f32>,
  @location(1) tintAndFlags : vec4<f32>,
};

@vertex
fn vs_main(input : VertexInput) -> VertexOutput {
  let inst = instances[input.instanceIndex];
  let worldPos = inst.worldMatrix * vec4<f32>(input.position, 1.0);
  let worldNorm = normalize((inst.worldMatrix * vec4<f32>(input.normal, 0.0)).xyz);

  var out : VertexOutput;
  out.clipPosition = camera.viewProj * worldPos;
  out.worldNormal = worldNorm;
  out.tintAndFlags = inst.tintAndFlags;
  return out;
}

@fragment
fn fs_main(input : VertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let l = normalize(camera.lightDir.xyz);
  let ndl = max(dot(n, l), 0.0);
  let lighting = 0.28 + ndl * 0.72;
  let baseColor = input.tintAndFlags.rgb;
  let highlight = input.tintAndFlags.a;
  let finalColor = mix(baseColor * lighting, vec3<f32>(0.98, 0.62, 0.16), highlight * 0.45);
  return vec4<f32>(finalColor, 1.0);
}
`;

export interface SceneGraphNodeInstanceInput {
  readonly id: string;
  readonly profileCode: string;
  /** Row-major 4×4 světová matice ze scénového grafu. */
  readonly worldMatrix: readonly number[];
  readonly sectionWidthMm: number;
  readonly sectionHeightMm: number;
  readonly lengthMm: number;
  readonly visible: boolean;
  readonly selected?: boolean;
  readonly isDirty?: boolean;
  readonly colorRgb?: readonly [number, number, number];
}

export type InstancedRenderBackendMode =
  | 'webgpu'
  | 'threejs-instanced-fallback'
  | 'headless-buffer-only';

export interface ProfileInstanceBatchStats {
  readonly profileCode: string;
  readonly instanceCount: number;
  readonly byteLength: number;
  readonly dirtyUploads: number;
}

export interface WebGpuPipelineStats {
  readonly mode: InstancedRenderBackendMode;
  readonly totalBatches: number;
  readonly totalInstances: number;
  readonly drawCalls: number;
  readonly bufferBytes: number;
  readonly syncCount: number;
  readonly batches: readonly ProfileInstanceBatchStats[];
}

interface InternalGpuAdapterLike {
  requestDevice(): Promise<InternalGpuDeviceLike | null>;
}

interface InternalGpuLike {
  requestAdapter(): Promise<InternalGpuAdapterLike | null>;
}

interface InternalGpuDeviceLike {
  createShaderModule(descriptor: { readonly code: string }): unknown;
  createBuffer(descriptor: { readonly size: number; readonly usage: number }): InternalGpuBufferLike;
  readonly queue: {
    writeBuffer(buffer: InternalGpuBufferLike, bufferOffset: number, data: Float32Array): void;
  };
  destroy(): void;
}

interface InternalGpuBufferLike {
  destroy(): void;
}

function getNavigatorGpu(): InternalGpuLike | null {
  if (typeof navigator === 'undefined') return null;
  const candidate = (navigator as Navigator & { readonly gpu?: InternalGpuLike }).gpu;
  return candidate ?? null;
}

/**
 * Zabalí pole instancí jednoho typu profilu do kompaktního `Float32Array`
 * (column-major `mat4x4<f32>` pro WGSL + `vec4<f32>` barva/příznak výběru).
 */
export function packProfileInstanceBuffer(
  instances: readonly SceneGraphNodeInstanceInput[],
): Float32Array {
  const buffer = new Float32Array(instances.length * FLOATS_PER_PROFILE_INSTANCE);

  for (let i = 0; i < instances.length; i += 1) {
    const inst = instances[i]!;
    const offset = i * FLOATS_PER_PROFILE_INSTANCE;
    const m = inst.worldMatrix;
    const sx = Math.max(1, inst.sectionWidthMm);
    const sy = Math.max(1, inst.sectionHeightMm);
    const sz = Math.max(1, inst.lengthMm);

    // Převod z row-major (AssemblySceneGraph) na column-major (WGSL / WebGPU) se škálou průřezu
    buffer[offset + 0] = (m[0] ?? 1) * sx;
    buffer[offset + 1] = (m[4] ?? 0) * sx;
    buffer[offset + 2] = (m[8] ?? 0) * sx;
    buffer[offset + 3] = m[12] ?? 0;

    buffer[offset + 4] = (m[1] ?? 0) * sy;
    buffer[offset + 5] = (m[5] ?? 1) * sy;
    buffer[offset + 6] = (m[9] ?? 0) * sy;
    buffer[offset + 7] = m[13] ?? 0;

    buffer[offset + 8] = (m[2] ?? 0) * sz;
    buffer[offset + 9] = (m[6] ?? 0) * sz;
    buffer[offset + 10] = (m[10] ?? 1) * sz;
    buffer[offset + 11] = m[14] ?? 0;

    buffer[offset + 12] = m[3] ?? 0;
    buffer[offset + 13] = m[7] ?? 0;
    buffer[offset + 14] = m[11] ?? 0;
    buffer[offset + 15] = m[15] ?? 1;

    const rgb = inst.colorRgb ?? [0.68, 0.74, 0.81];
    buffer[offset + 16] = rgb[0];
    buffer[offset + 17] = rgb[1];
    buffer[offset + 18] = rgb[2];
    buffer[offset + 19] = inst.selected ? 1.0 : inst.isDirty ? 0.5 : 0.0;
  }

  return buffer;
}

interface BatchEntry {
  readonly profileCode: string;
  packedBuffer: Float32Array;
  instanceCount: number;
  dirtyUploads: number;
  gpuBuffer: InternalGpuBufferLike | null;
  threeMesh: THREE.InstancedMesh | null;
}

const GPUBUFFER_USAGE_STORAGE = 0x0080;
const GPUBUFFER_USAGE_COPY_DST = 0x0008;

/**
 * Instanční renderovací pipeline pro profily napojená na scénový graf.
 * Automaticky využívá WebGPU (je-li dostupné) nebo `Three.js InstancedMesh` jako fallback.
 */
export class WebGpuInstancedProfilePipeline {
  private mode: InstancedRenderBackendMode = 'headless-buffer-only';
  private gpuDevice: InternalGpuDeviceLike | null = null;
  private shaderModule: unknown = null;
  private readonly batches = new Map<string, BatchEntry>();
  private readonly threeGroup = new THREE.Group();
  private readonly sharedUnitGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly sharedMaterial = new THREE.MeshStandardMaterial({
    color: 0xc4ccd6,
    metalness: 0.45,
    roughness: 0.38,
  });
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpColor = new THREE.Color();
  private syncCount = 0;

  async initialize(options?: { readonly preferThreeFallback?: boolean }): Promise<InstancedRenderBackendMode> {
    if (!options?.preferThreeFallback) {
      const gpu = getNavigatorGpu();
      if (gpu) {
        try {
          const adapter = await gpu.requestAdapter();
          const device = adapter ? await adapter.requestDevice() : null;
          if (device) {
            this.gpuDevice = device;
            this.shaderModule = device.createShaderModule({ code: PROFILE_INSTANCED_WGSL });
            this.mode = 'webgpu';
            return this.mode;
          }
        } catch {
          // Přechod na fallback níže
        }
      }
    }

    if (typeof document !== 'undefined') {
      this.mode = 'threejs-instanced-fallback';
      return this.mode;
    }

    this.mode = 'headless-buffer-only';
    return this.mode;
  }

  getMode(): InstancedRenderBackendMode {
    return this.mode;
  }

  getWgslSource(): string {
    return PROFILE_INSTANCED_WGSL;
  }

  getShaderModule(): unknown {
    return this.shaderModule;
  }

  getThreeGroup(): THREE.Group {
    return this.threeGroup;
  }

  getPackedBuffer(profileCode: string): Float32Array | undefined {
    return this.batches.get(profileCode)?.packedBuffer;
  }

  /**
   * Synchronizuje viditelné uzly scénového grafu do instančních batchů podle `profileCode`.
   * Každý unikátní typ profilu odpovídá jednomu draw callu.
   */
  syncFromSceneGraphNodes(nodes: readonly SceneGraphNodeInstanceInput[]): WebGpuPipelineStats {
    this.syncCount += 1;

    const grouped = new Map<string, SceneGraphNodeInstanceInput[]>();
    for (const node of nodes) {
      if (!node.visible) continue;
      const list = grouped.get(node.profileCode) ?? [];
      list.push(node);
      grouped.set(node.profileCode, list);
    }

    // Odstranění starých batchů, které již nejsou ve scéně
    for (const [code, batch] of this.batches.entries()) {
      if (!grouped.has(code)) {
        batch.gpuBuffer?.destroy();
        if (batch.threeMesh) {
          this.threeGroup.remove(batch.threeMesh);
          batch.threeMesh.dispose();
        }
        this.batches.delete(code);
      }
    }

    for (const [profileCode, instances] of grouped.entries()) {
      const packed = packProfileInstanceBuffer(instances);
      const existing = this.batches.get(profileCode);

      if (existing) {
        existing.packedBuffer = packed;
        existing.instanceCount = instances.length;
        existing.dirtyUploads += 1;

        if (this.mode === 'webgpu' && this.gpuDevice) {
          existing.gpuBuffer?.destroy();
          existing.gpuBuffer = this.gpuDevice.createBuffer({
            size: Math.max(80, packed.byteLength),
            usage: GPUBUFFER_USAGE_STORAGE | GPUBUFFER_USAGE_COPY_DST,
          });
          this.gpuDevice.queue.writeBuffer(existing.gpuBuffer, 0, packed);
        }

        if (this.mode === 'threejs-instanced-fallback') {
          this.syncThreeInstancedMesh(existing, instances, packed);
        }
      } else {
        let gpuBuffer: InternalGpuBufferLike | null = null;
        if (this.mode === 'webgpu' && this.gpuDevice) {
          gpuBuffer = this.gpuDevice.createBuffer({
            size: Math.max(80, packed.byteLength),
            usage: GPUBUFFER_USAGE_STORAGE | GPUBUFFER_USAGE_COPY_DST,
          });
          this.gpuDevice.queue.writeBuffer(gpuBuffer, 0, packed);
        }

        const entry: BatchEntry = {
          profileCode,
          packedBuffer: packed,
          instanceCount: instances.length,
          dirtyUploads: 1,
          gpuBuffer,
          threeMesh: null,
        };

        if (this.mode === 'threejs-instanced-fallback') {
          this.syncThreeInstancedMesh(entry, instances, packed);
        }

        this.batches.set(profileCode, entry);
      }
    }

    return this.getStats();
  }

  private syncThreeInstancedMesh(
    entry: BatchEntry,
    instances: readonly SceneGraphNodeInstanceInput[],
    packed: Float32Array,
  ): void {
    if (!entry.threeMesh || entry.threeMesh.count !== instances.length) {
      if (entry.threeMesh) {
        this.threeGroup.remove(entry.threeMesh);
        entry.threeMesh.dispose();
      }
      const mesh = new THREE.InstancedMesh(
        this.sharedUnitGeometry,
        this.sharedMaterial,
        instances.length,
      );
      mesh.name = `instanced-profile:${entry.profileCode}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      entry.threeMesh = mesh;
      this.threeGroup.add(mesh);
    }

    for (let i = 0; i < instances.length; i += 1) {
      const offset = i * FLOATS_PER_PROFILE_INSTANCE;
      this.tmpMatrix.fromArray(packed, offset);
      entry.threeMesh.setMatrixAt(i, this.tmpMatrix);

      const r = packed[offset + 16] ?? 0.7;
      const g = packed[offset + 17] ?? 0.75;
      const b = packed[offset + 18] ?? 0.82;
      const flag = packed[offset + 19] ?? 0;
      if (flag > 0.75) {
        this.tmpColor.setRGB(0.98, 0.62, 0.16);
      } else {
        this.tmpColor.setRGB(r, g, b);
      }
      entry.threeMesh.setColorAt(i, this.tmpColor);
    }

    entry.threeMesh.instanceMatrix.needsUpdate = true;
    if (entry.threeMesh.instanceColor) {
      entry.threeMesh.instanceColor.needsUpdate = true;
    }
  }

  getStats(): WebGpuPipelineStats {
    const batchStats: ProfileInstanceBatchStats[] = [];
    let totalInstances = 0;
    let bufferBytes = 0;

    for (const batch of this.batches.values()) {
      batchStats.push({
        profileCode: batch.profileCode,
        instanceCount: batch.instanceCount,
        byteLength: batch.packedBuffer.byteLength,
        dirtyUploads: batch.dirtyUploads,
      });
      totalInstances += batch.instanceCount;
      bufferBytes += batch.packedBuffer.byteLength;
    }

    return {
      mode: this.mode,
      totalBatches: batchStats.length,
      totalInstances,
      drawCalls: batchStats.length,
      bufferBytes,
      syncCount: this.syncCount,
      batches: batchStats,
    };
  }

  dispose(): void {
    for (const batch of this.batches.values()) {
      batch.gpuBuffer?.destroy();
      if (batch.threeMesh) {
        this.threeGroup.remove(batch.threeMesh);
        batch.threeMesh.dispose();
      }
    }
    this.batches.clear();
    this.sharedUnitGeometry.dispose();
    this.sharedMaterial.dispose();
    this.gpuDevice?.destroy();
    this.gpuDevice = null;
    this.shaderModule = null;
  }
}
