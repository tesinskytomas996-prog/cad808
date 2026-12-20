/**
 * Meziprocesová / mexivláknová komunikace se sdílenou pamětí (`SharedArrayBuffer`)
 * pro přenos vygenerovaných 5-osých drah a uzlů BVH stromu z CPU worker poolu
 * přímo do WebGPU bufferů bez serializace (zero-copy).
 *
 * V prostředích bez COOP/COEP hlaviček (`crossOriginIsolated === false`) automaticky
 * používá kompatibilní fallback přes `ArrayBuffer` se stejným binárním layoutem.
 */

export interface SharedMemoryIpcConfig {
  /** Maximální počet 5-osých bodů dráhy uložených ve sdíleném bloku. */
  readonly maxToolpathPoints: number;
  /** Maximální počet BVH uzlů uložených ve sdíleném bloku. */
  readonly maxBvhNodes: number;
}

export interface ToolpathPointInput {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly feedMmMin: number;
}

export interface BvhNodePacket {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  /** Index levého potomka nebo -1 pro list. */
  readonly leftOrLeafOffset: number;
  /** Index pravého potomka nebo počet položek v listu. */
  readonly rightOrCount: number;
}

export interface WebGpuBufferTargetLike {
  queue?: {
    writeBuffer(
      buffer: unknown,
      bufferOffset: number,
      data: ArrayBufferView,
      dataOffset?: number,
      size?: number,
    ): void;
  };
}

/**
 * Binární layout hlavičky (`Int32Array`):
 *  [0] = toolpathGeneration (inkrementováno po kompletním zápisu)
 *  [1] = toolpathPointCount
 *  [2] = bvhGeneration
 *  [3] = bvhNodeCount
 *  [4] = stateFlag (0 = idle, 1 = writing, 2 = ready)
 */
const HEADER_INT32_COUNT = 8;
const HEADER_BYTE_LENGTH = HEADER_INT32_COUNT * 4;
// 1 bod dráhy = 8 × float32 (x, y, z, aDeg, cDeg, feed, pad, pad) — zarovnáno na 32 B pro WGSL
export const TOOLPATH_FLOATS_PER_POINT = 8;
// 1 BVH uzel = 8 × float32 (minX, minY, minZ, leftOrLeaf, maxX, maxY, maxZ, rightOrCount) — zarovnáno na 32 B
export const BVH_FLOATS_PER_NODE = 8;

export interface SharedMemoryIpcSnapshot {
  readonly usesSharedArrayBuffer: boolean;
  readonly totalByteLength: number;
  readonly toolpathGeneration: number;
  readonly toolpathPointCount: number;
  readonly bvhGeneration: number;
  readonly bvhNodeCount: number;
}

export class SharedMemoryIpcChannel {
  readonly usesSharedArrayBuffer: boolean;
  readonly buffer: ArrayBufferLike;
  readonly maxToolpathPoints: number;
  readonly maxBvhNodes: number;

  private readonly headerView: Int32Array;
  private readonly toolpathView: Float32Array;
  private readonly bvhView: Float32Array;
  private readonly toolpathByteOffset: number;
  private readonly bvhByteOffset: number;

  constructor(config: Partial<SharedMemoryIpcConfig> = {}, existingBuffer?: ArrayBufferLike) {
    this.maxToolpathPoints = Math.max(16, Math.round(config.maxToolpathPoints ?? 8192));
    this.maxBvhNodes = Math.max(16, Math.round(config.maxBvhNodes ?? 4096));

    const toolpathBytes = this.maxToolpathPoints * TOOLPATH_FLOATS_PER_POINT * 4;
    const bvhBytes = this.maxBvhNodes * BVH_FLOATS_PER_NODE * 4;
    this.toolpathByteOffset = HEADER_BYTE_LENGTH;
    this.bvhByteOffset = this.toolpathByteOffset + toolpathBytes;
    const totalBytes = this.bvhByteOffset + bvhBytes;

    const sabSupported =
      typeof SharedArrayBuffer !== 'undefined' &&
      (typeof globalThis.crossOriginIsolated !== 'boolean' || globalThis.crossOriginIsolated);

    if (existingBuffer) {
      this.buffer = existingBuffer;
      this.usesSharedArrayBuffer =
        typeof SharedArrayBuffer !== 'undefined' && existingBuffer instanceof SharedArrayBuffer;
    } else if (sabSupported) {
      this.buffer = new SharedArrayBuffer(totalBytes);
      this.usesSharedArrayBuffer = true;
    } else {
      this.buffer = new ArrayBuffer(totalBytes);
      this.usesSharedArrayBuffer = false;
    }

    this.headerView = new Int32Array(this.buffer, 0, HEADER_INT32_COUNT);
    this.toolpathView = new Float32Array(
      this.buffer,
      this.toolpathByteOffset,
      this.maxToolpathPoints * TOOLPATH_FLOATS_PER_POINT,
    );
    this.bvhView = new Float32Array(
      this.buffer,
      this.bvhByteOffset,
      this.maxBvhNodes * BVH_FLOATS_PER_NODE,
    );
  }

  /**
   * Zapíše 5-osé body dráhy přímo do sdíleného Float32Array bez JSON serializace.
   */
  publishToolpath(points: readonly ToolpathPointInput[]): number {
    const count = Math.min(points.length, this.maxToolpathPoints);
    this.setStateFlag(1);

    for (let i = 0; i < count; i += 1) {
      const p = points[i]!;
      const base = i * TOOLPATH_FLOATS_PER_POINT;
      this.toolpathView[base] = p.x;
      this.toolpathView[base + 1] = p.y;
      this.toolpathView[base + 2] = p.z;
      this.toolpathView[base + 3] = p.aDeg;
      this.toolpathView[base + 4] = p.cDeg;
      this.toolpathView[base + 5] = p.feedMmMin;
      this.toolpathView[base + 6] = 0;
      this.toolpathView[base + 7] = 0;
    }

    const nextGen = this.atomicLoad(0) + 1;
    this.atomicStore(1, count);
    this.atomicStore(0, nextGen);
    this.setStateFlag(2);
    return nextGen;
  }

  /**
   * Zapíše BVH strom přímo do zarovnaného Float32Array bez serializace.
   */
  publishBvhNodes(nodes: readonly BvhNodePacket[]): number {
    const count = Math.min(nodes.length, this.maxBvhNodes);
    this.setStateFlag(1);

    for (let i = 0; i < count; i += 1) {
      const n = nodes[i]!;
      const base = i * BVH_FLOATS_PER_NODE;
      this.bvhView[base] = n.minX;
      this.bvhView[base + 1] = n.minY;
      this.bvhView[base + 2] = n.minZ;
      this.bvhView[base + 3] = n.leftOrLeafOffset;
      this.bvhView[base + 4] = n.maxX;
      this.bvhView[base + 5] = n.maxY;
      this.bvhView[base + 6] = n.maxZ;
      this.bvhView[base + 7] = n.rightOrCount;
    }

    const nextGen = this.atomicLoad(2) + 1;
    this.atomicStore(3, count);
    this.atomicStore(2, nextGen);
    this.setStateFlag(2);
    return nextGen;
  }

  /**
   * Vrací přímý pohled na aktivní úsek dráhy (zero-copy subarray) pro WebGPU.
   */
  getToolpathGpuView(): Float32Array {
    const count = this.atomicLoad(1);
    return this.toolpathView.subarray(0, count * TOOLPATH_FLOATS_PER_POINT);
  }

  /**
   * Vrací přímý pohled na aktivní uzly BVH stromu (zero-copy subarray) pro WebGPU.
   */
  getBvhGpuView(): Float32Array {
    const count = this.atomicLoad(3);
    return this.bvhView.subarray(0, count * BVH_FLOATS_PER_NODE);
  }

  /**
   * Přímo nahraje sdílenou paměť do WebGPU bufferů bez mezi-serializace.
   * Vrací počet nahraných bajtů (pokud není dostupný GPUDevice, provede dry-run).
   */
  uploadToWebGpuBuffers(
    device: WebGpuBufferTargetLike | null,
    targets: {
      readonly toolpathBuffer?: unknown;
      readonly bvhBuffer?: unknown;
    },
  ): { readonly toolpathBytes: number; readonly bvhBytes: number; readonly uploaded: boolean } {
    const tpView = this.getToolpathGpuView();
    const bvhView = this.getBvhGpuView();
    let uploaded = false;

    if (device?.queue) {
      if (targets.toolpathBuffer && tpView.byteLength > 0) {
        device.queue.writeBuffer(targets.toolpathBuffer, 0, tpView);
        uploaded = true;
      }
      if (targets.bvhBuffer && bvhView.byteLength > 0) {
        device.queue.writeBuffer(targets.bvhBuffer, 0, bvhView);
        uploaded = true;
      }
    }

    return {
      toolpathBytes: tpView.byteLength,
      bvhBytes: bvhView.byteLength,
      uploaded,
    };
  }

  getSnapshot(): SharedMemoryIpcSnapshot {
    return {
      usesSharedArrayBuffer: this.usesSharedArrayBuffer,
      totalByteLength: this.buffer.byteLength,
      toolpathGeneration: this.atomicLoad(0),
      toolpathPointCount: this.atomicLoad(1),
      bvhGeneration: this.atomicLoad(2),
      bvhNodeCount: this.atomicLoad(3),
    };
  }

  private atomicLoad(index: number): number {
    if (this.usesSharedArrayBuffer && typeof Atomics !== 'undefined') {
      return Atomics.load(this.headerView, index);
    }
    return this.headerView[index]!;
  }

  private atomicStore(index: number, value: number): void {
    if (this.usesSharedArrayBuffer && typeof Atomics !== 'undefined') {
      Atomics.store(this.headerView, index, value);
    } else {
      this.headerView[index] = value;
    }
  }

  private setStateFlag(flag: number): void {
    this.atomicStore(4, flag);
    if (this.usesSharedArrayBuffer && typeof Atomics !== 'undefined') {
      try {
        Atomics.notify(this.headerView, 4);
      } catch {
        // Atomics.notify není povoleno v hlavním vlákně některých prohlížečů — bezpečně ignorujeme
      }
    }
  }
}
