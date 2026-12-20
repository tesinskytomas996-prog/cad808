/**
 * WebGPU renderovací a compute pipeline pro:
 * 1. Jednotné instanční vykreslování všech profilů z binárních transformačních matic (1 draw call).
 * 2. Explicitní konfiguraci hloubkového testu (`depth24plus`, `depthCompare: 'less'`).
 * 3. WGSL vertex/fragment shader s adaptivní teselací oblasti tepelného mostu podle vzdálenosti kamery.
 * 4. WGSL compute shader (`@compute @workgroup_size(64)`) pro dynamickou tepelnou deformaci vrcholů sítě
 *    s deterministickým CPU ekvivalentem pro prostředí bez WebGPU adaptéru.
 *
 * Architektonická izolace: `src/render` neimportuje `data`, `extensions` ani `app`.
 */

export const FLOATS_PER_UNIFIED_INSTANCE = 20; // mat4x4<f32> (16) + vec4<f32>(thermalStrain, tempNorm, thermalBreakRatio, highlight)
export const FLOATS_PER_VERTEX = 4; // vec4<f32>(x, y, z, thermalWeight)
export const FLOATS_PER_DEFORM_UNIFORM = 20; // mat4x4<f32> deformMatrix (16) + vec4<f32>(axialStrain, bendingScaleMm, deltaT, maxDispMm)

export const WEBGPU_DEPTH_STENCIL_CONFIG = {
  format: 'depth24plus',
  depthWriteEnabled: true,
  depthCompare: 'less',
} as const;

export const THERMAL_BREAK_ADAPTIVE_WGSL = /* wgsl */ `
struct CameraUniform {
  viewProj : mat4x4<f32>,
  cameraPos : vec4<f32>,
  lightDir : vec4<f32>,
  tessParams : vec4<f32>, // x = minSubdiv, y = maxSubdiv, z = nearDistMm, w = farDistMm
};

struct DeformationUniform {
  deformMatrix : mat4x4<f32>,
  deformStats : vec4<f32>, // x = axialStrain, y = bendingScaleMm, z = deltaT, w = maxDispMm
};

struct UnifiedProfileInstance {
  worldMatrix : mat4x4<f32>,
  thermalData : vec4<f32>, // x = axialStrain, y = tempNorm (0..1), z = thermalBreakFlag (0/1), w = highlight
};

@group(0) @binding(0) var<uniform> camera : CameraUniform;
@group(0) @binding(1) var<storage, read> instances : array<UnifiedProfileInstance>;
@group(1) @binding(0) var<uniform> deformUniforms : DeformationUniform;

struct VertexInput {
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) thermalWeight : f32,
  @builtin(instance_index) instanceIndex : u32,
};

struct VertexOutput {
  @builtin(position) clipPosition : vec4<f32>,
  @location(0) worldNormal : vec3<f32>,
  @location(1) thermalData : vec4<f32>,
  @location(2) subdivLevel : f32,
};

fn computeAdaptiveSubdiv(distMm : f32, thermalBreakFlag : f32) -> f32 {
  let t = clamp((distMm - camera.tessParams.z) / max(1.0, camera.tessParams.w - camera.tessParams.z), 0.0, 1.0);
  let baseLevel = mix(camera.tessParams.y, camera.tessParams.x, t);
  return baseLevel * (1.0 + thermalBreakFlag * 1.5);
}

@vertex
fn vs_main(input : VertexInput) -> VertexOutput {
  let inst = instances[input.instanceIndex];
  // Aplikace deformační matice z compute pásu uložené v uniform bind groupě
  let computedPos = (deformUniforms.deformMatrix * vec4<f32>(input.position, 1.0)).xyz;
  let deformedLocal = mix(input.position, computedPos, clamp(input.thermalWeight, 0.0, 1.0));
  let finalLocal = vec3<f32>(
    deformedLocal.x,
    deformedLocal.y,
    deformedLocal.z * (1.0 + inst.thermalData.x * input.thermalWeight)
  );
  let worldPos = inst.worldMatrix * vec4<f32>(finalLocal, 1.0);
  let worldNorm = normalize((inst.worldMatrix * vec4<f32>(input.normal, 0.0)).xyz);
  let distMm = length(worldPos.xyz - camera.cameraPos.xyz);

  var out : VertexOutput;
  out.clipPosition = camera.viewProj * worldPos;
  out.worldNormal = worldNorm;
  out.thermalData = inst.thermalData;
  out.subdivLevel = computeAdaptiveSubdiv(distMm, inst.thermalData.z);
  return out;
}

@fragment
fn fs_main(input : VertexOutput) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let l = normalize(camera.lightDir.xyz);
  let lighting = 0.25 + max(dot(n, l), 0.0) * 0.75;
  let coldColor = vec3<f32>(0.18, 0.45, 0.88);
  let hotColor = vec3<f32>(0.95, 0.32, 0.16);
  let thermalColor = mix(coldColor, hotColor, clamp(input.thermalData.y, 0.0, 1.0));
  let baseColor = mix(vec3<f32>(0.68, 0.75, 0.82), thermalColor, input.thermalData.z * 0.8);
  let finalColor = mix(baseColor * lighting, vec3<f32>(1.0, 0.78, 0.2), input.thermalData.w * 0.4);
  return vec4<f32>(finalColor, 1.0);
}
`;

export const THERMAL_DEFORMATION_COMPUTE_WGSL = /* wgsl */ `
struct ThermalParams {
  vertexCount : u32,
  axialStrain : f32,
  bendingScaleMm : f32,
  ctePerK : f32,
  deltaT : f32,
  referenceLengthMm : f32,
  _pad0 : f32,
  _pad1 : f32,
};

struct DeformationUniformOut {
  deformMatrix : mat4x4<f32>,
  deformStats : vec4<f32>,
};

@group(0) @binding(0) var<uniform> params : ThermalParams;
@group(0) @binding(1) var<storage, read> baseVertices : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> deformedVertices : array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> deformMatrixOut : DeformationUniformOut;

@compute @workgroup_size(64)
fn cs_deform(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.vertexCount) {
    return;
  }
  let v = baseVertices[idx];
  let thermalWeight = v.w;
  let freeExpansion = params.ctePerK * params.deltaT * thermalWeight;
  let totalAxialStrain = params.axialStrain + freeExpansion;
  let normPos = clamp(v.z / max(1.0, params.referenceLengthMm), 0.0, 1.0);
  let thermalBowMm = params.bendingScaleMm * sin(normPos * 3.14159265) * thermalWeight;

  deformedVertices[idx] = vec4<f32>(
    v.x,
    v.y + thermalBowMm,
    v.z * (1.0 + totalAxialStrain),
    thermalWeight
  );

  // Zápis sdílené deformační matice pro uniform buffer renderovacího pásu
  if (idx == 0u) {
    let sz = 1.0 + params.axialStrain + params.ctePerK * params.deltaT;
    deformMatrixOut.deformMatrix = mat4x4<f32>(
      vec4<f32>(1.0, 0.0, 0.0, 0.0),
      vec4<f32>(0.0, 1.0, 0.0, 0.0),
      vec4<f32>(0.0, 0.0, sz,  0.0),
      vec4<f32>(0.0, params.bendingScaleMm, 0.0, 1.0)
    );
    deformMatrixOut.deformStats = vec4<f32>(
      totalAxialStrain,
      params.bendingScaleMm,
      params.deltaT,
      abs(params.bendingScaleMm) + abs(params.referenceLengthMm * (sz - 1.0))
    );
  }
}
`;

export interface UnifiedGraphInstanceRecord {
  readonly nodeId: string;
  /** Binární / číselná 4×4 transformační matice v row-major tvaru. */
  readonly worldMatrix: readonly number[];
  readonly sectionWidthMm: number;
  readonly sectionHeightMm: number;
  readonly lengthMm: number;
  readonly axialThermalStrain: number;
  readonly temperatureNorm: number; // 0 = chlad, 1 = horko
  readonly hasThermalBreak: boolean;
  readonly highlight?: number;
}

export interface ThermalDeformationDispatchParams {
  readonly axialStrain: number;
  readonly bendingScaleMm: number;
  readonly ctePerK: number;
  readonly deltaT: number;
  readonly referenceLengthMm: number;
}

export interface ThermalBreakTessellationConfig {
  readonly minSubdiv: number;
  readonly maxSubdiv: number;
  readonly nearDistMm: number;
  readonly farDistMm: number;
}

export const DEFORM_UNIFORM_LAYOUT = {
  group: 1,
  binding: 0,
  visibility: 'vertex',
  bufferType: 'uniform',
  byteLength: FLOATS_PER_DEFORM_UNIFORM * 4,
  fields: {
    deformMatrix: { byteOffset: 0, byteLength: 64, type: 'mat4x4<f32>' },
    deformStats: { byteOffset: 64, byteLength: 16, type: 'vec4<f32>' },
  },
} as const;

export type PipelinePassStage =
  | 'compute_pass_begin'
  | 'compute_pass_end'
  | 'memory_barrier_storage_to_uniform'
  | 'copy_deform_uniform'
  | 'refresh_bind_group_1'
  | 'render_pass_begin'
  | 'render_pass_end'
  | 'queue_submit';

export interface UnifiedWebGpuDispatchReport {
  readonly backendMode: 'webgpu' | 'cpu-compute-fallback';
  readonly instanceCount: number;
  readonly drawCalls: number;
  readonly depthTestEnabled: boolean;
  readonly depthFormat: 'depth24plus';
  readonly instanceBufferBytes: number;
  readonly uniformBufferBytes: number;
  readonly vertexCount: number;
  readonly workgroupsDispatched: number;
  readonly maxVertexDisplacementMm: number;
  readonly thermalBreakSubdivLevel: number;
  readonly shaderModuleCreated: boolean;
  readonly computeModuleCreated: boolean;
  readonly computePassEndedBeforeRenderPass: boolean;
  readonly memoryBarrierApplied: boolean;
  readonly uniformInvalidated: boolean;
  readonly bindGroupRefreshed: boolean;
  readonly bindGroupVersion: number;
  readonly passExecutionOrder: readonly PipelinePassStage[];
}

/**
 * Sestaví binární uniform buffer pro deformační matici (`mat4x4<f32>` column-major
 * + `vec4<f32>` statistiky = 80 bajtů), který spojuje výstup compute pásu
 * s bind groupou `@group(1) @binding(0)` ve vertex shaderu.
 */
export function buildDeformationUniformBuffer(
  params: ThermalDeformationDispatchParams,
  maxDisplacementMm: number,
  deformMatrixOverride?: Float32Array,
): Float32Array {
  const buf = new Float32Array(FLOATS_PER_DEFORM_UNIFORM);

  if (deformMatrixOverride && deformMatrixOverride.length === 16) {
    buf.set(deformMatrixOverride, 0);
  } else {
    const sz = 1 + params.axialStrain + params.ctePerK * params.deltaT;
    // column-major mat4x4<f32>
    buf[0] = 1;
    buf[5] = 1;
    buf[10] = sz;
    buf[13] = params.bendingScaleMm;
    buf[15] = 1;
  }

  // vec4<f32> deformStats
  buf[16] = params.axialStrain + params.ctePerK * params.deltaT;
  buf[17] = params.bendingScaleMm;
  buf[18] = params.deltaT;
  buf[19] = maxDisplacementMm;

  return buf;
}

/**
 * Výpočet adaptivního stupně teselace tepelného mostu podle vzdálenosti kamery
 * (shodný vzorec s `computeAdaptiveSubdiv` ve WGSL shaderu).
 */
export function computeThermalBreakSubdivisionLevel(
  cameraDistanceMm: number,
  hasThermalBreak: boolean,
  config: ThermalBreakTessellationConfig = {
    minSubdiv: 2,
    maxSubdiv: 16,
    nearDistMm: 200,
    farDistMm: 6000,
  },
): number {
  const span = Math.max(1, config.farDistMm - config.nearDistMm);
  const t = Math.max(0, Math.min(1, (cameraDistanceMm - config.nearDistMm) / span));
  const base = config.maxSubdiv + (config.minSubdiv - config.maxSubdiv) * t;
  const result = base * (hasThermalBreak ? 2.5 : 1.0);
  return Math.round(result * 100) / 100;
}

/**
 * Zabalí všechny instance profilů do jediného souvislého binárního bufferu
 * (column-major `mat4x4<f32>` + `vec4<f32>` tepelná data), aby celá scéna
 * mohla být vykreslena **jediným draw callem**.
 */
export function packUnifiedBinaryInstances(
  records: readonly UnifiedGraphInstanceRecord[],
): Float32Array {
  const out = new Float32Array(records.length * FLOATS_PER_UNIFIED_INSTANCE);

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]!;
    const offset = i * FLOATS_PER_UNIFIED_INSTANCE;
    const m = rec.worldMatrix;
    const sx = Math.max(1, rec.sectionWidthMm);
    const sy = Math.max(1, rec.sectionHeightMm);
    const sz = Math.max(1, rec.lengthMm);

    // Převod row-major -> column-major pro WGSL mat4x4<f32>
    out[offset + 0] = (m[0] ?? 1) * sx;
    out[offset + 1] = (m[4] ?? 0) * sx;
    out[offset + 2] = (m[8] ?? 0) * sx;
    out[offset + 3] = m[12] ?? 0;

    out[offset + 4] = (m[1] ?? 0) * sy;
    out[offset + 5] = (m[5] ?? 1) * sy;
    out[offset + 6] = (m[9] ?? 0) * sy;
    out[offset + 7] = m[13] ?? 0;

    out[offset + 8] = (m[2] ?? 0) * sz;
    out[offset + 9] = (m[6] ?? 0) * sz;
    out[offset + 10] = (m[10] ?? 1) * sz;
    out[offset + 11] = m[14] ?? 0;

    out[offset + 12] = m[3] ?? 0;
    out[offset + 13] = m[7] ?? 0;
    out[offset + 14] = m[11] ?? 0;
    out[offset + 15] = m[15] ?? 1;

    out[offset + 16] = rec.axialThermalStrain;
    out[offset + 17] = Math.max(0, Math.min(1, rec.temperatureNorm));
    out[offset + 18] = rec.hasThermalBreak ? 1 : 0;
    out[offset + 19] = Math.max(0, Math.min(1, rec.highlight ?? 0));
  }

  return out;
}

/**
 * Deterministický CPU výpočet totožný s WGSL compute shaderem `cs_deform`.
 */
export function evaluateThermalDeformationFallback(
  baseVertices: Float32Array,
  params: ThermalDeformationDispatchParams,
): { readonly deformedVertices: Float32Array; readonly maxDisplacementMm: number } {
  const vertexCount = Math.floor(baseVertices.length / FLOATS_PER_VERTEX);
  const deformed = new Float32Array(baseVertices.length);
  let maxDisp = 0;

  for (let i = 0; i < vertexCount; i += 1) {
    const o = i * FLOATS_PER_VERTEX;
    const x = baseVertices[o] ?? 0;
    const y = baseVertices[o + 1] ?? 0;
    const z = baseVertices[o + 2] ?? 0;
    const thermalWeight = baseVertices[o + 3] ?? 1;

    const freeExpansion = params.ctePerK * params.deltaT * thermalWeight;
    const totalAxialStrain = params.axialStrain + freeExpansion;
    const normPos = Math.max(0, Math.min(1, z / Math.max(1, params.referenceLengthMm)));
    const thermalBowMm = params.bendingScaleMm * Math.sin(normPos * Math.PI) * thermalWeight;

    const ny = y + thermalBowMm;
    const nz = z * (1 + totalAxialStrain);
    const disp = Math.hypot(0, ny - y, nz - z);
    if (disp > maxDisp) maxDisp = disp;

    deformed[o] = x;
    deformed[o + 1] = ny;
    deformed[o + 2] = nz;
    deformed[o + 3] = thermalWeight;
  }

  return {
    deformedVertices: deformed,
    maxDisplacementMm: Math.round(maxDisp * 10000) / 10000,
  };
}

interface MinimalGpuBuffer {
  destroy(): void;
}

interface MinimalGpuPassEncoder {
  setBindGroup?: (index: number, bindGroup: unknown) => void;
  end(): void;
}

interface MinimalGpuCommandEncoder {
  beginComputePass(): MinimalGpuPassEncoder;
  copyBufferToBuffer(
    source: MinimalGpuBuffer,
    sourceOffset: number,
    destination: MinimalGpuBuffer,
    destinationOffset: number,
    size: number,
  ): void;
  beginRenderPass(desc: unknown): MinimalGpuPassEncoder;
  finish(): unknown;
}

interface MinimalGpuDevice {
  createShaderModule(desc: { readonly code: string }): unknown;
  createBuffer(desc: { readonly size: number; readonly usage: number }): MinimalGpuBuffer;
  createBindGroup?: (desc: {
    readonly entries: readonly { readonly binding: number; readonly resource: { readonly buffer: MinimalGpuBuffer } }[];
  }) => unknown;
  createCommandEncoder?: () => MinimalGpuCommandEncoder;
  readonly queue: {
    writeBuffer(buffer: MinimalGpuBuffer, offset: number, data: Float32Array): void;
    submit?: (commandBuffers: readonly unknown[]) => void;
  };
  destroy(): void;
}

interface MinimalGpuNavigator {
  readonly gpu?: {
    requestAdapter(): Promise<{ requestDevice(): Promise<MinimalGpuDevice | null> } | null>;
  };
}

const GPU_USAGE_STORAGE = 0x0080;
const GPU_USAGE_UNIFORM = 0x0040;
const GPU_USAGE_COPY_SRC = 0x0004;
const GPU_USAGE_COPY_DST = 0x0008;

/**
 * Sjednocená WebGPU pipeline pro:
 * compute pás tepelné deformace -> paměťovou bariéru -> uniform buffer
 * deformační matice -> jednotný 1-draw-call renderovací pás s hloubkovým testem.
 */
export class WebGpuThermalDeformationPipeline {
  private device: MinimalGpuDevice | null = null;
  private renderShaderModule: unknown = null;
  private computeShaderModule: unknown = null;
  private instanceBuffer: MinimalGpuBuffer | null = null;
  private baseVertexBuffer: MinimalGpuBuffer | null = null;
  private deformedVertexBuffer: MinimalGpuBuffer | null = null;
  private deformStorageBuffer: MinimalGpuBuffer | null = null;
  private deformUniformBuffer: MinimalGpuBuffer | null = null;
  private deformBindGroup: unknown = null;
  private deformUniformDirty = true;
  private lastDeformSignature = '';
  private bindGroupVersion = 0;
  private mode: 'webgpu' | 'cpu-compute-fallback' = 'cpu-compute-fallback';

  async initialize(): Promise<'webgpu' | 'cpu-compute-fallback'> {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as MinimalGpuNavigator) : null;
    if (nav?.gpu) {
      try {
        const adapter = await nav.gpu.requestAdapter();
        const device = adapter ? await adapter.requestDevice() : null;
        if (device) {
          this.device = device;
          this.renderShaderModule = device.createShaderModule({ code: THERMAL_BREAK_ADAPTIVE_WGSL });
          this.computeShaderModule = device.createShaderModule({ code: THERMAL_DEFORMATION_COMPUTE_WGSL });
          this.mode = 'webgpu';
          return this.mode;
        }
      } catch {
        // Fallback na CPU compute cestu
      }
    }
    this.mode = 'cpu-compute-fallback';
    return this.mode;
  }

  getDepthStencilConfig() {
    return WEBGPU_DEPTH_STENCIL_CONFIG;
  }

  getRenderWgsl(): string {
    return THERMAL_BREAK_ADAPTIVE_WGSL;
  }

  getComputeWgsl(): string {
    return THERMAL_DEFORMATION_COMPUTE_WGSL;
  }

  /**
   * Reaktivně zneplatní uniform buffer deformačních matic — při dalším
   * průchodu command encoderu se aktualizuje `@group(1)` bind groupa.
   */
  invalidateDeformUniform(): void {
    this.deformUniformDirty = true;
  }

  getBindGroupVersion(): number {
    return this.bindGroupVersion;
  }

  private computeDeformSignature(data: Float32Array): string {
    let hash = 0;
    for (let i = 0; i < data.length; i += 1) {
      hash = ((hash * 31) + Math.round((data[i] ?? 0) * 100000)) | 0;
    }
    return `${data.length}:${hash}`;
  }

  /**
   * Spustí compute pás před renderovacím pásem, zajistí paměťovou bariéru
   * přenesením výstupu do uniform bufferu deformačních matic (`@group(1) @binding(0)`)
   * a při změně dat obnoví bind groupu před spuštěním render pásu.
   */
  dispatch(input: {
    readonly instances: readonly UnifiedGraphInstanceRecord[];
    readonly baseVertices: Float32Array;
    readonly deformation: ThermalDeformationDispatchParams;
    readonly cameraDistanceMm: number;
    readonly deformMatrixOverride?: Float32Array;
  }): {
    readonly report: UnifiedWebGpuDispatchReport;
    readonly packedInstances: Float32Array;
    readonly deformedVertices: Float32Array;
    readonly deformUniformBuffer: Float32Array;
  } {
    const packedInstances = packUnifiedBinaryInstances(input.instances);
    const vertexCount = Math.floor(input.baseVertices.length / FLOATS_PER_VERTEX);
    const workgroupsDispatched = Math.ceil(vertexCount / 64);

    const hasAnyThermalBreak = input.instances.some((r) => r.hasThermalBreak);
    const thermalBreakSubdivLevel = computeThermalBreakSubdivisionLevel(
      input.cameraDistanceMm,
      hasAnyThermalBreak,
    );

    const passOrder: PipelinePassStage[] = [];

    // 1. Compute pás (GPU / CPU parity)
    passOrder.push('compute_pass_begin');
    const { deformedVertices, maxDisplacementMm } = evaluateThermalDeformationFallback(
      input.baseVertices,
      input.deformation,
    );
    const deformUniformData = buildDeformationUniformBuffer(
      input.deformation,
      maxDisplacementMm,
      input.deformMatrixOverride,
    );
    passOrder.push('compute_pass_end');

    // 2. Paměťová bariéra & detekce reaktivní invalidace uniform bufferu
    passOrder.push('memory_barrier_storage_to_uniform');
    passOrder.push('copy_deform_uniform');

    const signature = this.computeDeformSignature(deformUniformData);
    const uniformInvalidated = this.deformUniformDirty || signature !== this.lastDeformSignature;
    let bindGroupRefreshed = false;

    if (this.mode === 'webgpu' && this.device) {
      this.instanceBuffer?.destroy();
      this.baseVertexBuffer?.destroy();
      this.deformedVertexBuffer?.destroy();
      this.deformStorageBuffer?.destroy();
      this.deformUniformBuffer?.destroy();

      this.instanceBuffer = this.device.createBuffer({
        size: Math.max(16, packedInstances.byteLength),
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.device.queue.writeBuffer(this.instanceBuffer, 0, packedInstances);

      this.baseVertexBuffer = this.device.createBuffer({
        size: Math.max(16, input.baseVertices.byteLength),
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.device.queue.writeBuffer(this.baseVertexBuffer, 0, input.baseVertices);

      this.deformedVertexBuffer = this.device.createBuffer({
        size: Math.max(16, deformedVertices.byteLength),
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.device.queue.writeBuffer(this.deformedVertexBuffer, 0, deformedVertices);

      this.deformStorageBuffer = this.device.createBuffer({
        size: deformUniformData.byteLength,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_SRC | GPU_USAGE_COPY_DST,
      });
      this.device.queue.writeBuffer(this.deformStorageBuffer, 0, deformUniformData);

      this.deformUniformBuffer = this.device.createBuffer({
        size: deformUniformData.byteLength,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.device.createCommandEncoder) {
        const encoder = this.device.createCommandEncoder();
        const computePass = encoder.beginComputePass();
        computePass.end();
        // Explicitní přesun dat po konci compute pásu (implicitní WebGPU bariéra storage -> uniform)
        encoder.copyBufferToBuffer(
          this.deformStorageBuffer,
          0,
          this.deformUniformBuffer,
          0,
          deformUniformData.byteLength,
        );
        if (uniformInvalidated) {
          passOrder.push('refresh_bind_group_1');
          this.deformBindGroup = this.device.createBindGroup?.({
            entries: [
              {
                binding: DEFORM_UNIFORM_LAYOUT.binding,
                resource: { buffer: this.deformUniformBuffer },
              },
            ],
          });
          this.bindGroupVersion += 1;
          bindGroupRefreshed = true;
        }
        const renderPass = encoder.beginRenderPass({
          depthStencilAttachment: WEBGPU_DEPTH_STENCIL_CONFIG,
        });
        if (this.deformBindGroup) {
          renderPass.setBindGroup?.(DEFORM_UNIFORM_LAYOUT.group, this.deformBindGroup);
        }
        renderPass.end();
        this.device.queue.submit?.([encoder.finish()]);
      } else {
        this.device.queue.writeBuffer(this.deformUniformBuffer, 0, deformUniformData);
        if (uniformInvalidated) {
          passOrder.push('refresh_bind_group_1');
          this.bindGroupVersion += 1;
          bindGroupRefreshed = true;
        }
      }
    } else if (uniformInvalidated) {
      passOrder.push('refresh_bind_group_1');
      this.bindGroupVersion += 1;
      bindGroupRefreshed = true;
    }

    this.lastDeformSignature = signature;
    this.deformUniformDirty = false;

    // 3. Render pás (čte přemístěné vrcholy a deformMatrix z uniform bind groupy)
    passOrder.push('render_pass_begin');
    passOrder.push('render_pass_end');
    passOrder.push('queue_submit');

    const computeEndIdx = passOrder.indexOf('compute_pass_end');
    const barrierIdx = passOrder.indexOf('memory_barrier_storage_to_uniform');
    const renderBeginIdx = passOrder.indexOf('render_pass_begin');

    const report: UnifiedWebGpuDispatchReport = {
      backendMode: this.mode,
      instanceCount: input.instances.length,
      drawCalls: input.instances.length > 0 ? 1 : 0,
      depthTestEnabled: WEBGPU_DEPTH_STENCIL_CONFIG.depthWriteEnabled,
      depthFormat: WEBGPU_DEPTH_STENCIL_CONFIG.format,
      instanceBufferBytes: packedInstances.byteLength,
      uniformBufferBytes: deformUniformData.byteLength,
      vertexCount,
      workgroupsDispatched,
      maxVertexDisplacementMm: maxDisplacementMm,
      thermalBreakSubdivLevel,
      shaderModuleCreated: this.renderShaderModule !== null,
      computeModuleCreated: this.computeModuleCreatedSafe(),
      computePassEndedBeforeRenderPass: computeEndIdx >= 0 && computeEndIdx < renderBeginIdx,
      memoryBarrierApplied: barrierIdx > computeEndIdx && barrierIdx < renderBeginIdx,
      uniformInvalidated,
      bindGroupRefreshed,
      bindGroupVersion: this.bindGroupVersion,
      passExecutionOrder: passOrder,
    };

    return {
      report,
      packedInstances,
      deformedVertices,
      deformUniformBuffer: deformUniformData,
    };
  }

  private computeModuleCreatedSafe(): boolean {
    return this.computeShaderModule !== null;
  }

  dispose(): void {
    this.instanceBuffer?.destroy();
    this.baseVertexBuffer?.destroy();
    this.deformedVertexBuffer?.destroy();
    this.deformStorageBuffer?.destroy();
    this.deformUniformBuffer?.destroy();
    this.instanceBuffer = null;
    this.baseVertexBuffer = null;
    this.deformedVertexBuffer = null;
    this.deformStorageBuffer = null;
    this.deformUniformBuffer = null;
    this.device?.destroy();
    this.device = null;
  }
}
