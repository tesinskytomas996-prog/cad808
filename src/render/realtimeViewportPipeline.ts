import {
  PROFILE_INSTANCED_WGSL,
  WebGpuInstancedProfilePipeline,
  type InstancedRenderBackendMode,
  type SceneGraphNodeInstanceInput,
  type WebGpuPipelineStats,
} from './webgpuInstancedProfiles';
import {
  FLOATS_PER_VERTEX,
  THERMAL_BREAK_ADAPTIVE_WGSL,
  THERMAL_DEFORMATION_COMPUTE_WGSL,
  WebGpuThermalDeformationPipeline,
  type ThermalDeformationDispatchParams,
  type UnifiedGraphInstanceRecord,
} from './webgpuThermalDeformationPipeline';

/**
 * Sjednocená real-time vykreslovací pipeline viewportu (WebGPU + Three.js/headless parita).
 * Propojuje:
 *  1. Uniformní buffer scény (`SceneCameraUniforms`: viewProj + lightDir + thermalScale + time),
 *  2. Instanční buffer B-rep těles (`WebGpuInstancedProfilePipeline`),
 *  3. Deformační compute/render shader (`WebGpuThermalDeformationPipeline`),
 *  4. Real-time buffer 5-osých drah nástroje a kolizních zón přímo ve scéně.
 *
 * Architektonická izolace (`src/render`): žádné importy z `data`, `extensions` ani `app`.
 */

export const SCENE_UNIFORM_FLOATS = 24; // mat4x4 viewProj (16) + vec4 lightDir (4) + vec4 params (4)
export const TOOLPATH_SEGMENT_FLOATS = 8; // start xyz + kind (4) + end xyz + hazardSeverity (4)

export interface ToolpathGpuSegmentInput {
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly kind: 'rapid' | 'plunge' | 'cut' | 'retract';
  readonly hazardSeverity?: 'none' | 'warning' | 'error';
}

export interface RealtimeViewportFrameMetrics {
  readonly backendMode: InstancedRenderBackendMode;
  readonly sceneUniformByteLength: number;
  readonly instancePipelineStats: WebGpuPipelineStats;
  readonly thermalVertexCount: number;
  readonly toolpathSegmentCount: number;
  readonly toolpathBufferBytes: number;
  readonly hazardSegmentCount: number;
}

export const TOOLPATH_OVERLAY_WGSL = /* wgsl */ `
struct SceneUniform {
  viewProj : mat4x4<f32>,
  lightDir : vec4<f32>,
  renderFlags : vec4<f32>, // x = thermalScale, y = timeSec, z = showCollisionHighlight, w = unused
};

struct ToolpathVertex {
  @location(0) position : vec3<f32>,
  @location(1) kindAndHazard : vec2<f32>, // x = 0 rapid / 1 cut / 2 plunge, y = 0 ok / 1 warning / 2 error
};

@group(0) @binding(0) var<uniform> sceneUbo : SceneUniform;

struct TpOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) color : vec3<f32>,
};

@vertex
fn vs_toolpath(input : ToolpathVertex) -> TpOut {
  var out : TpOut;
  out.clipPos = sceneUbo.viewProj * vec4<f32>(input.position, 1.0);
  if (input.kindAndHazard.y > 1.5) {
    out.color = vec3<f32>(0.95, 0.22, 0.26); // kritická kolize / singularita
  } else if (input.kindAndHazard.y > 0.5) {
    out.color = vec3<f32>(0.98, 0.72, 0.16); // varování rychloposuvu
  } else if (input.kindAndHazard.x < 0.5) {
    out.color = vec3<f32>(0.96, 0.65, 0.18); // G0 rapid
  } else if (input.kindAndHazard.x > 1.5) {
    out.color = vec3<f32>(0.90, 0.35, 0.45); // plunge
  } else {
    out.color = vec3<f32>(0.18, 0.85, 0.54); // G1 řez
  }
  return out;
}

@fragment
fn fs_toolpath(input : TpOut) -> @location(0) vec4<f32> {
  return vec4<f32>(input.color, 1.0);
}
`;

/**
 * Zabalí uniformní data scény do zarovnaného `Float32Array` (96 bajtů).
 */
export function packSceneUniformBuffer(params: {
  readonly viewProjMatrix16: readonly number[];
  readonly lightDir: readonly [number, number, number];
  readonly thermalScale: number;
  readonly elapsedSec: number;
  readonly highlightCollisions: boolean;
}): Float32Array {
  const out = new Float32Array(new ArrayBuffer(SCENE_UNIFORM_FLOATS * 4));
  for (let i = 0; i < 16; i += 1) {
    out[i] = params.viewProjMatrix16[i] ?? (i % 5 === 0 ? 1 : 0);
  }
  out[16] = params.lightDir[0];
  out[17] = params.lightDir[1];
  out[18] = params.lightDir[2];
  out[19] = 1.0;
  out[20] = params.thermalScale;
  out[21] = params.elapsedSec;
  out[22] = params.highlightCollisions ? 1.0 : 0.0;
  out[23] = 0.0;
  return out;
}

/**
 * Zabalí segmenty dráhy nástroje a označení kolizí do GPU vertex/line bufferu.
 */
export function packToolpathOverlayBuffer(
  segments: readonly ToolpathGpuSegmentInput[],
): Float32Array {
  const out = new Float32Array(new ArrayBuffer(segments.length * TOOLPATH_SEGMENT_FLOATS * 4));
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const off = i * TOOLPATH_SEGMENT_FLOATS;
    const kindCode = seg.kind === 'rapid' || seg.kind === 'retract' ? 0 : seg.kind === 'plunge' ? 2 : 1;
    const hazCode =
      seg.hazardSeverity === 'error' ? 2 : seg.hazardSeverity === 'warning' ? 1 : 0;
    out[off + 0] = seg.from[0];
    out[off + 1] = seg.from[1];
    out[off + 2] = seg.from[2];
    out[off + 3] = kindCode;
    out[off + 4] = seg.to[0];
    out[off + 5] = seg.to[1];
    out[off + 6] = seg.to[2];
    out[off + 7] = hazCode;
  }
  return out;
}

export class RealtimeViewportRenderPipeline {
  private readonly instancedPipeline = new WebGpuInstancedProfilePipeline();
  private readonly thermalPipeline = new WebGpuThermalDeformationPipeline();
  private sceneUniformBuffer: Float32Array = new Float32Array(SCENE_UNIFORM_FLOATS);
  private toolpathBuffer: Float32Array = new Float32Array(0);
  private lastThermalVertexCount = 0;
  private lastToolpathSegmentCount = 0;
  private lastHazardSegmentCount = 0;

  async initialize(options?: { readonly preferThreeFallback?: boolean }): Promise<InstancedRenderBackendMode> {
    await this.thermalPipeline.initialize();
    return this.instancedPipeline.initialize(options);
  }

  getShaderSources(): {
    readonly instancedProfilesWgsl: string;
    readonly thermalAdaptiveWgsl: string;
    readonly thermalDeformWgsl: string;
    readonly toolpathOverlayWgsl: string;
  } {
    return {
      instancedProfilesWgsl: PROFILE_INSTANCED_WGSL,
      thermalAdaptiveWgsl: THERMAL_BREAK_ADAPTIVE_WGSL,
      thermalDeformWgsl: THERMAL_DEFORMATION_COMPUTE_WGSL,
      toolpathOverlayWgsl: TOOLPATH_OVERLAY_WGSL,
    };
  }

  getSceneUniformBuffer(): Float32Array {
    return this.sceneUniformBuffer;
  }

  getToolpathBuffer(): Float32Array {
    return this.toolpathBuffer;
  }

  /**
   * Synchronizuje v jednom snímku uniformní buffer scény, instanční buffer B-rep profilů,
   * tepelnou deformaci sítě a GPU buffer drah nástroje s označenými kolizemi.
   */
  async syncFrame(frame: {
    readonly viewProjMatrix16: readonly number[];
    readonly lightDir?: readonly [number, number, number];
    readonly thermalScale: number;
    readonly elapsedSec: number;
    readonly cameraDistanceMm?: number;
    readonly instances: readonly SceneGraphNodeInstanceInput[];
    readonly thermalPass?: {
      readonly unifiedInstances: readonly UnifiedGraphInstanceRecord[];
      readonly baseVertices: Float32Array;
      readonly deformation: ThermalDeformationDispatchParams;
    };
    readonly toolpathSegments: readonly ToolpathGpuSegmentInput[];
  }): Promise<RealtimeViewportFrameMetrics> {
    const hazardCount = frame.toolpathSegments.filter(
      (s) => s.hazardSeverity === 'warning' || s.hazardSeverity === 'error',
    ).length;

    this.sceneUniformBuffer = packSceneUniformBuffer({
      viewProjMatrix16: frame.viewProjMatrix16,
      lightDir: frame.lightDir ?? [0.55, 0.72, 0.42],
      thermalScale: frame.thermalScale,
      elapsedSec: frame.elapsedSec,
      highlightCollisions: hazardCount > 0,
    });

    const instanceStats = this.instancedPipeline.syncFromSceneGraphNodes(frame.instances);

    if (frame.thermalPass && frame.thermalPass.baseVertices.length >= FLOATS_PER_VERTEX) {
      const res = this.thermalPipeline.dispatch({
        instances: frame.thermalPass.unifiedInstances,
        baseVertices: frame.thermalPass.baseVertices,
        deformation: frame.thermalPass.deformation,
        cameraDistanceMm: frame.cameraDistanceMm ?? 1200,
      });
      this.lastThermalVertexCount = res.report.vertexCount;
    } else {
      this.lastThermalVertexCount = 0;
    }

    this.toolpathBuffer = packToolpathOverlayBuffer(frame.toolpathSegments);
    this.lastToolpathSegmentCount = frame.toolpathSegments.length;
    this.lastHazardSegmentCount = hazardCount;

    return {
      backendMode: instanceStats.mode,
      sceneUniformByteLength: this.sceneUniformBuffer.byteLength,
      instancePipelineStats: instanceStats,
      thermalVertexCount: this.lastThermalVertexCount,
      toolpathSegmentCount: this.lastToolpathSegmentCount,
      toolpathBufferBytes: this.toolpathBuffer.byteLength,
      hazardSegmentCount: this.lastHazardSegmentCount,
    };
  }

  dispose(): void {
    this.instancedPipeline.dispose();
    this.thermalPipeline.dispose();
  }
}

export const BREP_WIREFRAME_AND_THERMAL_MAP_WGSL = /* wgsl */ `
struct ViewportMatrixUbo {
  viewProj : mat4x4<f32>,
  modelMatrix : mat4x4<f32>,
  thermalParams : vec4<f32>, // x = maxDeformMm, y = colormapIntensity, z = wireframeMode (0/1), w = timeSec
};

@group(0) @binding(0) var<uniform> vpUbo : ViewportMatrixUbo;

struct BrepVertexIn {
  @location(0) position : vec3<f32>,
  @location(1) normal : vec3<f32>,
  @location(2) scalarTempNorm : f32, // 0..1 tepelná deformace
};

struct BrepVertexOut {
  @builtin(position) clipPos : vec4<f32>,
  @location(0) worldNormal : vec3<f32>,
  @location(1) scalarTempNorm : f32,
};

fn thermalHeatmapColor(t : f32) -> vec3<f32> {
  let u = clamp(t, 0.0, 1.0);
  if (u < 0.25) {
    return mix(vec3<f32>(0.10, 0.30, 0.85), vec3<f32>(0.08, 0.78, 0.88), u / 0.25);
  } else if (u < 0.5) {
    return mix(vec3<f32>(0.08, 0.78, 0.88), vec3<f32>(0.18, 0.84, 0.42), (u - 0.25) / 0.25);
  } else if (u < 0.75) {
    return mix(vec3<f32>(0.18, 0.84, 0.42), vec3<f32>(0.96, 0.72, 0.14), (u - 0.5) / 0.25);
  }
  return mix(vec3<f32>(0.96, 0.72, 0.14), vec3<f32>(0.92, 0.18, 0.22), (u - 0.75) / 0.25);
}

@vertex
fn vs_brep_thermal(input : BrepVertexIn) -> BrepVertexOut {
  var out : BrepVertexOut;
  let worldPos = vpUbo.modelMatrix * vec4<f32>(input.position, 1.0);
  out.clipPos = vpUbo.viewProj * worldPos;
  out.worldNormal = normalize((vpUbo.modelMatrix * vec4<f32>(input.normal, 0.0)).xyz);
  out.scalarTempNorm = input.scalarTempNorm;
  return out;
}

@fragment
fn fs_brep_thermal(input : BrepVertexOut) -> @location(0) vec4<f32> {
  if (vpUbo.thermalParams.z > 0.5) {
    return vec4<f32>(0.12, 0.16, 0.22, 1.0); // ostrá hrana drátěného modelu B-rep
  }
  let light = max(0.25, dot(normalize(input.worldNormal), normalize(vec3<f32>(0.5, 0.8, 0.4))));
  let heatRgb = thermalHeatmapColor(input.scalarTempNorm);
  let baseRgb = mix(vec3<f32>(0.76, 0.80, 0.85), heatRgb, clamp(vpUbo.thermalParams.y, 0.0, 1.0));
  return vec4<f32>(baseRgb * light, 1.0);
}
`;

export interface BrepRenderBodyInput {
  readonly bodyId: string;
  readonly profileCode: string;
  readonly worldMatrix4x4: readonly number[];
  readonly solidVertices: readonly number[];
  readonly wireframeEdges: readonly number[];
  readonly normalizedThermalDeformation: number;
}

export interface WebGpuViewportRenderPassResult {
  readonly backendMode: InstancedRenderBackendMode;
  readonly solidBodyCount: number;
  readonly wireframeEdgeVertexCount: number;
  readonly syncedUniformBytes: number;
  readonly thermalMapColorsRgb: Readonly<Record<string, readonly [number, number, number]>>;
  readonly wireframeBufferBytes: number;
  readonly syncedMatrixUniformsByBody: Readonly<Record<string, Float32Array>>;
}

/**
 * Výpočet barevné mapy tepelných deformací v paritě se shaderem `thermalHeatmapColor`.
 */
export function computeThermalColorMapRgb(
  tNorm: number,
): readonly [number, number, number] {
  const u = Math.max(0, Math.min(1, tNorm));
  const lerp = (a: readonly [number, number, number], b: readonly [number, number, number], k: number) =>
    [
      Math.round((a[0] + (b[0] - a[0]) * k) * 1000) / 1000,
      Math.round((a[1] + (b[1] - a[1]) * k) * 1000) / 1000,
      Math.round((a[2] + (b[2] - a[2]) * k) * 1000) / 1000,
    ] as const;
  if (u < 0.25) return lerp([0.1, 0.3, 0.85], [0.08, 0.78, 0.88], u / 0.25);
  if (u < 0.5) return lerp([0.08, 0.78, 0.88], [0.18, 0.84, 0.42], (u - 0.25) / 0.25);
  if (u < 0.75) return lerp([0.18, 0.84, 0.42], [0.96, 0.72, 0.14], (u - 0.5) / 0.25);
  return lerp([0.96, 0.72, 0.14], [0.92, 0.18, 0.22], (u - 0.75) / 0.25);
}

/**
 * Real-time renderer pro WebGPU viewport vykreslující B-rep geometrii,
 * drátěné modely a barevné mapy tepelných deformací se synchronizací
 * transformačních matic scény přímo do uniform bufferů shaderů.
 */
export class WebGpuBrepThermalViewportRenderer {
  private readonly corePipeline = new RealtimeViewportRenderPipeline();
  private wireframeEdgeBuffer: Float32Array = new Float32Array(0);
  private matrixUniformsByBody: Record<string, Float32Array> = {};
  private initializedMode: InstancedRenderBackendMode = 'headless-buffer-only';

  async initialize(options?: { readonly preferThreeFallback?: boolean }): Promise<InstancedRenderBackendMode> {
    this.initializedMode = await this.corePipeline.initialize(options);
    return this.initializedMode;
  }

  getWgslShaderSource(): string {
    return BREP_WIREFRAME_AND_THERMAL_MAP_WGSL;
  }

  /**
   * Synchronizuje transformační matice scény přímo s uniform buffery shaderu (36 floatů / 144 B na uzel)
   * a vygeneruje drátěné modely + barevnou mapu tepelných deformací.
   */
  renderDeformedAssemblyFrame(params: {
    readonly viewProjMatrix16: readonly number[];
    readonly bodies: readonly BrepRenderBodyInput[];
    readonly colormapIntensity: number;
    readonly showWireframe: boolean;
    readonly elapsedSec: number;
  }): WebGpuViewportRenderPassResult {
    const nextUniforms: Record<string, Float32Array> = {};
    const thermalColors: Record<string, readonly [number, number, number]> = {};
    let totalWireFloats = 0;

    for (const body of params.bodies) {
      // Uniformní buffer `ViewportMatrixUbo`: viewProj (16) + modelMatrix (16) + thermalParams (4) = 36 floatů (144 B)
      const ubo = new Float32Array(36);
      for (let i = 0; i < 16; i += 1) {
        ubo[i] = params.viewProjMatrix16[i] ?? (i % 5 === 0 ? 1 : 0);
        ubo[16 + i] = body.worldMatrix4x4[i] ?? (i % 5 === 0 ? 1 : 0);
      }
      ubo[32] = body.normalizedThermalDeformation;
      ubo[33] = params.colormapIntensity;
      ubo[34] = params.showWireframe ? 1.0 : 0.0;
      ubo[35] = params.elapsedSec;
      nextUniforms[body.bodyId] = ubo;

      thermalColors[body.bodyId] = computeThermalColorMapRgb(
        body.normalizedThermalDeformation,
      );
      if (params.showWireframe) {
        totalWireFloats += body.wireframeEdges.length;
      }
    }

    const wireOut = new Float32Array(totalWireFloats);
    if (params.showWireframe) {
      let cursor = 0;
      for (const body of params.bodies) {
        wireOut.set(body.wireframeEdges, cursor);
        cursor += body.wireframeEdges.length;
      }
    }
    this.wireframeEdgeBuffer = wireOut;
    this.matrixUniformsByBody = nextUniforms;

    return {
      backendMode: this.initializedMode,
      solidBodyCount: params.bodies.length,
      wireframeEdgeVertexCount: Math.floor(totalWireFloats / 3),
      syncedUniformBytes: params.bodies.length * 36 * 4,
      thermalMapColorsRgb: thermalColors,
      wireframeBufferBytes: this.wireframeEdgeBuffer.byteLength,
      syncedMatrixUniformsByBody: this.matrixUniformsByBody,
    };
  }

  dispose(): void {
    this.corePipeline.dispose();
  }
}

