/**
 * Bezalokační (GC-free) lineární paměťová aréna nad předalokovaným `ArrayBuffer`
 * pro přímý přístup k bufferům geometrie (vrcholy, normály, indexy, 5-osé řezné kontury).
 * Zamezuje opakovaným heap realokacím a pauzám garbage collectoru v horkém výpočetním cyklu.
 */

export interface GeometryArenaStats {
  readonly capacityBytes: number;
  readonly usedBytes: number;
  readonly peakUsedBytes: number;
  readonly allocationCount: number;
  readonly resetCount: number;
  readonly overflowFallbackCount: number;
}

export class GeometryBufferArena {
  private readonly buffer: ArrayBuffer;
  private readonly capacityBytes: number;
  private byteOffset = 0;
  private peakUsedBytes = 0;
  private allocationCount = 0;
  private resetCount = 0;
  private overflowFallbackCount = 0;

  constructor(capacityBytes = 4 * 1024 * 1024) {
    // Zarovnáno na násobek 16 B (bezpečné pro TypedArrays i SIMD/WebGPU upload)
    this.capacityBytes = Math.max(1024, Math.ceil(capacityBytes / 16) * 16);
    this.buffer = new ArrayBuffer(this.capacityBytes);
  }

  /**
   * Přidělí přímo zarovnaný `Float32Array` pohled bez nové heap alokace.
   */
  allocateFloat32(length: number): Float32Array {
    const safeLen = Math.max(0, Math.floor(length));
    const alignedStart = this.alignOffset(4);
    const bytesNeeded = safeLen * 4;

    if (alignedStart + bytesNeeded > this.capacityBytes) {
      this.overflowFallbackCount += 1;
      return new Float32Array(safeLen);
    }

    const view = new Float32Array(this.buffer, alignedStart, safeLen);
    this.byteOffset = alignedStart + bytesNeeded;
    this.allocationCount += 1;
    if (this.byteOffset > this.peakUsedBytes) this.peakUsedBytes = this.byteOffset;
    return view;
  }

  /**
   * Přidělí přímo zarovnaný `Uint32Array` pohled bez nové heap alokace.
   */
  allocateUint32(length: number): Uint32Array {
    const safeLen = Math.max(0, Math.floor(length));
    const alignedStart = this.alignOffset(4);
    const bytesNeeded = safeLen * 4;

    if (alignedStart + bytesNeeded > this.capacityBytes) {
      this.overflowFallbackCount += 1;
      return new Uint32Array(safeLen);
    }

    const view = new Uint32Array(this.buffer, alignedStart, safeLen);
    this.byteOffset = alignedStart + bytesNeeded;
    this.allocationCount += 1;
    if (this.byteOffset > this.peakUsedBytes) this.peakUsedBytes = this.byteOffset;
    return view;
  }

  /**
   * Zkopíruje stávající souřadnice do arény v O(n) bez nové alokace.
   */
  writeFloat32(source: readonly number[] | Float32Array): Float32Array {
    const view = this.allocateFloat32(source.length);
    for (let i = 0; i < source.length; i += 1) {
      view[i] = source[i]!;
    }
    return view;
  }

  /**
   * Uvolní celý výpočetní cyklus v O(1) pouze vynulováním ukazatele (bez GC).
   */
  resetCycle(): void {
    this.byteOffset = 0;
    this.resetCount += 1;
  }

  getStats(): GeometryArenaStats {
    return {
      capacityBytes: this.capacityBytes,
      usedBytes: this.byteOffset,
      peakUsedBytes: this.peakUsedBytes,
      allocationCount: this.allocationCount,
      resetCount: this.resetCount,
      overflowFallbackCount: this.overflowFallbackCount,
    };
  }

  private alignOffset(alignment: number): number {
    const rem = this.byteOffset % alignment;
    return rem === 0 ? this.byteOffset : this.byteOffset + (alignment - rem);
  }
}
