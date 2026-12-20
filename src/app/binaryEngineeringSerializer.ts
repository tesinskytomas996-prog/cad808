import type { Mat4 } from '../extensions/assembly/kinematics';
import type {
  BearingRotationSimulationReport,
  DynamicInternalBearingGeometry,
  NewtonRaphsonEquilibriumResult,
} from '../extensions/assembly/rollingBearingKinematics';
import type {
  NodalReactionAndStressResult,
  SymmetricStressTensor3x3,
} from '../extensions/assembly/structuralNodePostProcessor';
import {
  UnifiedDependencyGraph,
  type DagNode,
  type DagNodeKind,
  type DagNodeProvenance,
  type DerivedNodeStatus,
  type GraphRevisionSnapshot,
} from './state/dependencyGraph';

/**
 * Binární serializační vrstva (`CRT3` Binary Archive Format) pro přenositelné
 * ukládání kompletního inženýrského stavu:
 * 1. Deformovaného B-rep modelu (názvy těl, vrcholy Float32, globální matice 4×4 Float64),
 * 2. Extrahovaných napěťových tenzorů 3×3 a uzlových silových reakcí,
 * 3. Kinematiky speciálních valivých ložisek (provozní vůle, póza Newton-Raphson řešiče, dráha elementu),
 * opatřené hlavičkou s verzí a CRC32 kontrolním součtem pro budoucí archivní validaci.
 */

export const BINARY_ARCHIVE_MAGIC = 0x33545243; // 'CRT3' little-endian
export const BINARY_ARCHIVE_VERSION = 1;

export interface BinaryDeformedBrepBodyRecord {
  readonly bodyId: string;
  readonly profileCode: string;
  readonly globalMatrix4x4: Mat4;
  /** Zploštělé deformované vrcholy [x0, y0, z0, x1, y1, z1, ...]. */
  readonly deformedVerticesMm: readonly number[];
}

export interface BinaryEngineeringArchivePayload {
  readonly projectName: string;
  readonly revisionTag: string;
  readonly createdAtIso: string;
  readonly deformedBrepBodies: readonly BinaryDeformedBrepBodyRecord[];
  readonly stressTensors: readonly NodalReactionAndStressResult[];
  readonly bearingKinematics: {
    readonly bearingId: string;
    readonly designation: string;
    readonly equilibrium: NewtonRaphsonEquilibriumResult;
    readonly simulation: BearingRotationSimulationReport;
    readonly dynamicGeometry: DynamicInternalBearingGeometry;
  };
}

export interface BinaryArchiveDecodeResult {
  readonly verifiedChecksum: boolean;
  readonly checksumHex: string;
  readonly magicHex: string;
  readonly schemaVersion: number;
  readonly byteLength: number;
  readonly payload: BinaryEngineeringArchivePayload;
}

function crc32Bytes(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

class BinaryWriter {
  private buf = new ArrayBuffer(4096);
  private view = new DataView(this.buf);
  private bytes = new Uint8Array(this.buf);
  private offset = 0;
  private readonly encoder = new TextEncoder();

  private ensureCapacity(extra: number): void {
    const needed = this.offset + extra;
    if (needed <= this.buf.byteLength) return;
    let nextLen = this.buf.byteLength * 2;
    while (nextLen < needed) {
      nextLen *= 2;
    }
    const nextBuf = new ArrayBuffer(nextLen);
    new Uint8Array(nextBuf).set(this.bytes.subarray(0, this.offset));
    this.buf = nextBuf;
    this.view = new DataView(this.buf);
    this.bytes = new Uint8Array(this.buf);
  }

  writeUint32(val: number): void {
    this.ensureCapacity(4);
    this.view.setUint32(this.offset, val >>> 0, true);
    this.offset += 4;
  }

  writeUint8(val: number): void {
    this.ensureCapacity(1);
    this.view.setUint8(this.offset, val & 0xff);
    this.offset += 1;
  }

  writeFloat32(val: number): void {
    this.ensureCapacity(4);
    this.view.setFloat32(this.offset, val, true);
    this.offset += 4;
  }

  writeFloat64(val: number): void {
    this.ensureCapacity(8);
    this.view.setFloat64(this.offset, val, true);
    this.offset += 8;
  }

  writeString(text: string): void {
    const encoded = this.encoder.encode(text);
    this.writeUint32(encoded.byteLength);
    this.ensureCapacity(encoded.byteLength);
    this.bytes.set(encoded, this.offset);
    this.offset += encoded.byteLength;
  }

  finalizeWithChecksum(): Uint8Array {
    // Prvních 12 bytů: [magic u32][version u32][crc32 u32]
    const payloadSlice = this.bytes.subarray(12, this.offset);
    const crc = crc32Bytes(payloadSlice);
    this.view.setUint32(8, crc, true);
    return this.bytes.slice(0, this.offset);
  }
}

class BinaryReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private offset = 0;
  private readonly decoder = new TextDecoder();

  constructor(buffer: Uint8Array) {
    this.bytes = buffer;
    this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  readUint32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readUint8(): number {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  readFloat32(): number {
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readFloat64(): number {
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  readString(): string {
    const len = this.readUint32();
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return this.decoder.decode(slice);
  }
}

/**
 * Binární serializér kompletního návrhu (deformovaná B-rep tělesa, 3×3 tenzory napětí,
 * kinematické vazby a výsledky řešiče valivých ložisek).
 */
export class BinaryEngineeringArchiveSerializer {
  serialize(payload: BinaryEngineeringArchivePayload): {
    readonly bytes: Uint8Array;
    readonly checksumHex: string;
  } {
    const w = new BinaryWriter();

    // Hlavička (12 B): Magic + Verze + Placeholder pro CRC32
    w.writeUint32(BINARY_ARCHIVE_MAGIC);
    w.writeUint32(BINARY_ARCHIVE_VERSION);
    w.writeUint32(0);

    // Metadata
    w.writeString(payload.projectName);
    w.writeString(payload.revisionTag);
    w.writeString(payload.createdAtIso);

    // Sekce 1: Deformovaný B-rep model (globální matice 4×4 Float64 + vrcholy Float32)
    w.writeUint32(payload.deformedBrepBodies.length);
    for (const body of payload.deformedBrepBodies) {
      w.writeString(body.bodyId);
      w.writeString(body.profileCode);
      for (let i = 0; i < 16; i += 1) {
        w.writeFloat64(body.globalMatrix4x4[i] ?? 0);
      }
      w.writeUint32(body.deformedVerticesMm.length);
      for (const coord of body.deformedVerticesMm) {
        w.writeFloat32(coord);
      }
    }

    // Sekce 2: Napěťové tenzory 3×3 a uzlové reakce
    w.writeUint32(payload.stressTensors.length);
    for (const s of payload.stressTensors) {
      w.writeString(s.nodeId);
      w.writeString(s.profileCode);
      w.writeFloat64(s.nodalReactionForcesN[0]);
      w.writeFloat64(s.nodalReactionForcesN[1]);
      w.writeFloat64(s.nodalReactionForcesN[2]);
      w.writeFloat64(s.nodalReactionMomentsNm[0]);
      w.writeFloat64(s.nodalReactionMomentsNm[1]);
      w.writeFloat64(s.nodalReactionMomentsNm[2]);

      w.writeFloat64(s.stressTensorMPa.sigmaXX_MPa);
      w.writeFloat64(s.stressTensorMPa.sigmaYY_MPa);
      w.writeFloat64(s.stressTensorMPa.sigmaZZ_MPa);
      w.writeFloat64(s.stressTensorMPa.tauXY_MPa);
      w.writeFloat64(s.stressTensorMPa.tauXZ_MPa);
      w.writeFloat64(s.stressTensorMPa.tauYZ_MPa);

      w.writeFloat64(s.vonMisesStressMPa);
      w.writeFloat64(s.maxShearStressMPa);
      w.writeFloat64(s.yieldStrengthMPa);
      w.writeFloat64(s.allowableStressMPa);
      w.writeFloat64(s.safetyFactorAchieved);
      w.writeUint8(s.criticalHotspot ? 1 : 0);
      w.writeString(s.severity);
      w.writeString(s.diagnostics_cs);
    }

    // Sekce 3: Kinematika valivého ložiska, rovnováha Newton-Raphson a tepelná vůle
    const bk = payload.bearingKinematics;
    w.writeString(bk.bearingId);
    w.writeString(bk.designation);

    // 3a: Newton-Raphson rovnovážná póza (6-DOF) + norma rezidua
    w.writeUint8(bk.equilibrium.converged ? 1 : 0);
    w.writeUint32(bk.equilibrium.iterations);
    for (let i = 0; i < 6; i += 1) {
      w.writeFloat64(bk.equilibrium.equilibriumPose6Dof[i] ?? 0);
    }
    w.writeFloat64(bk.equilibrium.finalResidual.residualNormL2);

    // 3b: Tepelná vůle & přepočtené rozměry z MKP
    const dyn = bk.dynamicGeometry;
    w.writeString(dyn.catalogCode);
    w.writeFloat64(dyn.clearance.effectiveRadialClearanceUm);
    w.writeFloat64(dyn.clearance.effectiveAxialClearanceUm);
    w.writeFloat64(dyn.clearance.cageRpm);
    w.writeString(dyn.clearance.status);
    w.writeFloat64(dyn.effectivePitchDiameterMm);
    w.writeFloat64(dyn.effectiveContactAngleDeg);
    w.writeFloat64(dyn.rollingElementDiameterThermMm);

    // Matice 4×4 tělesa & vnitřního kroužku & přenosu zatížení
    for (let i = 0; i < 16; i += 1) {
      w.writeFloat64(dyn.assemblyMatrices.outerHousingMatrix[i] ?? 0);
    }
    for (let i = 0; i < 16; i += 1) {
      w.writeFloat64(dyn.assemblyMatrices.innerRingMatrix[i] ?? 0);
    }
    for (let i = 0; i < 16; i += 1) {
      w.writeFloat64(dyn.assemblyMatrices.loadTransferFrameMatrix[i] ?? 0);
    }

    // 3c: Krok po kroku simulace otáčení ložiska (polohy prvního elementu + úhly)
    w.writeUint32(bk.simulation.steps.length);
    for (const st of bk.simulation.steps) {
      w.writeUint32(st.stepIndex);
      w.writeFloat64(st.timeSec);
      w.writeFloat64(st.innerRingAngleDeg);
      w.writeFloat64(st.cageOrbitalAngleDeg);
      w.writeFloat64(st.elementSpinAngleDeg);
      w.writeFloat64(st.firstRollerWorldPosMm[0]);
      w.writeFloat64(st.firstRollerWorldPosMm[1]);
      w.writeFloat64(st.firstRollerWorldPosMm[2]);
    }

    const bytes = w.finalizeWithChecksum();
    const crc = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
      8,
      true,
    );
    return {
      bytes,
      checksumHex: crc.toString(16).padStart(8, '0'),
    };
  }

  deserialize(bytes: Uint8Array): BinaryArchiveDecodeResult {
    if (bytes.byteLength < 12) {
      throw new Error('Binární archiv je příliš krátký nebo poškozený.');
    }
    const r = new BinaryReader(bytes);
    const magic = r.readUint32();
    if (magic !== BINARY_ARCHIVE_MAGIC) {
      throw new Error(
        `Neplatná signatura binárního archivu: očekáváno CRT3, nalezeno 0x${magic.toString(16)}.`,
      );
    }
    const version = r.readUint32();
    const storedCrc = r.readUint32();
    const computedCrc = crc32Bytes(bytes.subarray(12));
    const verifiedChecksum = storedCrc === computedCrc;
    if (!verifiedChecksum) {
      throw new Error(
        `Selhalo ověření CRC32 kontrolního součtu binárního archivu (${storedCrc.toString(16)} !== ${computedCrc.toString(16)}).`,
      );
    }

    const projectName = r.readString();
    const revisionTag = r.readString();
    const createdAtIso = r.readString();

    const bodyCount = r.readUint32();
    const deformedBrepBodies: BinaryDeformedBrepBodyRecord[] = [];
    for (let b = 0; b < bodyCount; b += 1) {
      const bodyId = r.readString();
      const profileCode = r.readString();
      const m: number[] = [];
      for (let i = 0; i < 16; i += 1) m.push(r.readFloat64());
      const vLen = r.readUint32();
      const deformedVerticesMm: number[] = [];
      for (let i = 0; i < vLen; i += 1) {
        deformedVerticesMm.push(Math.round(r.readFloat32() * 10000) / 10000);
      }
      deformedBrepBodies.push({
        bodyId,
        profileCode,
        globalMatrix4x4: m as unknown as Mat4,
        deformedVerticesMm,
      });
    }

    const stressCount = r.readUint32();
    const stressTensors: NodalReactionAndStressResult[] = [];
    for (let sIdx = 0; sIdx < stressCount; sIdx += 1) {
      const nodeId = r.readString();
      const profileCode = r.readString();
      const fx = r.readFloat64();
      const fy = r.readFloat64();
      const fz = r.readFloat64();
      const mx = r.readFloat64();
      const my = r.readFloat64();
      const mz = r.readFloat64();

      const stressTensorMPa: SymmetricStressTensor3x3 = {
        sigmaXX_MPa: r.readFloat64(),
        sigmaYY_MPa: r.readFloat64(),
        sigmaZZ_MPa: r.readFloat64(),
        tauXY_MPa: r.readFloat64(),
        tauXZ_MPa: r.readFloat64(),
        tauYZ_MPa: r.readFloat64(),
      };
      const vonMisesStressMPa = r.readFloat64();
      const maxShearStressMPa = r.readFloat64();
      const yieldStrengthMPa = r.readFloat64();
      const allowableStressMPa = r.readFloat64();
      const safetyFactorAchieved = r.readFloat64();
      const criticalHotspot = r.readUint8() === 1;
      const severity = r.readString() as NodalReactionAndStressResult['severity'];
      const diagnostics_cs = r.readString();

      stressTensors.push({
        nodeId,
        profileCode,
        nodalReactionForcesN: [fx, fy, fz],
        nodalReactionMomentsNm: [mx, my, mz],
        stressTensorMPa,
        vonMisesStressMPa,
        maxShearStressMPa,
        yieldStrengthMPa,
        allowableStressMPa,
        safetyFactorAchieved,
        criticalHotspot,
        severity,
        diagnostics_cs,
      });
    }

    const bearingId = r.readString();
    const designation = r.readString();
    const converged = r.readUint8() === 1;
    const iterations = r.readUint32();
    const poseArr: number[] = [];
    for (let i = 0; i < 6; i += 1) poseArr.push(r.readFloat64());
    const residualNormL2 = r.readFloat64();

    const catalogCode = r.readString();
    const effectiveRadialClearanceUm = r.readFloat64();
    const effectiveAxialClearanceUm = r.readFloat64();
    const cageRpm = r.readFloat64();
    const status = r.readString() as BearingRotationSimulationReport['clearance']['status'];
    const effectivePitchDiameterMm = r.readFloat64();
    const effectiveContactAngleDeg = r.readFloat64();
    const rollingElementDiameterThermMm = r.readFloat64();

    const readMat = (): Mat4 => {
      const m: number[] = [];
      for (let i = 0; i < 16; i += 1) m.push(r.readFloat64());
      return m as unknown as Mat4;
    };
    const outerHousingMatrix = readMat();
    const innerRingMatrix = readMat();
    const loadTransferFrameMatrix = readMat();

    const stepCount = r.readUint32();
    const steps: BearingRotationSimulationReport['steps'][number][] = [];
    for (let i = 0; i < stepCount; i += 1) {
      const stepIndex = r.readUint32();
      const timeSec = r.readFloat64();
      const innerRingAngleDeg = r.readFloat64();
      const cageOrbitalAngleDeg = r.readFloat64();
      const elementSpinAngleDeg = r.readFloat64();
      const px = r.readFloat64();
      const py = r.readFloat64();
      const pz = r.readFloat64();
      steps.push({
        stepIndex,
        timeSec,
        innerRingAngleDeg,
        cageOrbitalAngleDeg,
        elementSpinAngleDeg,
        kinematicSolve: { globalMatrices: {}, transforms: {}, globalGripPoints: {} },
        firstRollerWorldPosMm: [px, py, pz],
      });
    }

    const poseTuple = poseArr as unknown as NewtonRaphsonEquilibriumResult['equilibriumPose6Dof'];
    const zeroJ = [0, 0, 0, 0, 0, 0] as const;

    const decodedClearance: BearingRotationSimulationReport['clearance'] = {
      bearingId,
      designation,
      operatingDeltaTInnerK: 0,
      operatingDeltaTOuterK: 0,
      innerRingExpansionUm: 0,
      outerRingAndHousingExpansionUm: 0,
      rollingElementExpansionUm: 0,
      centrifugalShaftGrowthUm: 0,
      effectiveRadialClearanceUm,
      effectiveAxialClearanceUm,
      clearanceDeltaUm: 0,
      status,
      cageRpm,
      elementSpinRpm: 0,
      diagnostics_cs: [],
    };

    const payload: BinaryEngineeringArchivePayload = {
      projectName,
      revisionTag,
      createdAtIso,
      deformedBrepBodies,
      stressTensors,
      bearingKinematics: {
        bearingId,
        designation,
        equilibrium: {
          converged,
          iterations,
          equilibriumPose6Dof: poseTuple,
          finalResidual: {
            residual6Dof: [0, 0, 0, 0, 0, 0],
            internalForce6Dof: [0, 0, 0, 0, 0, 0],
            residualNormL2,
          },
          jacobianAtEquilibrium: [zeroJ, zeroJ, zeroJ, zeroJ, zeroJ, zeroJ],
          convergenceTrace: [],
        },
        simulation: {
          bearing: {
            bearingId,
            designation,
            kind: 'hybrid_ceramic_spindle',
            sourceFormat: 'parametric_cortizo_hinge',
            boreDiameterMm: 0,
            outerDiameterMm: 0,
            widthMm: 0,
            pitchDiameterMm: effectivePitchDiameterMm,
            rollingElementDiameterMm: rollingElementDiameterThermMm,
            rollingElementCount: 0,
            contactAngleDeg: effectiveContactAngleDeg,
            nominalRadialClearanceUm: 0,
            nominalAxialClearanceUm: 0,
            innerRingCtePerK: 0,
            outerRingCtePerK: 0,
            housingCtePerK: 0,
            rollingElementCtePerK: 0,
            housingWallFitInterferenceUm: 0,
            referenceTempC: 20,
            approximate: false,
          },
          clearance: decodedClearance,
          steps,
          kinematicsValid: status !== 'thermal_seizure',
        },
        dynamicGeometry: {
          catalogCode,
          clearance: decodedClearance,
          effectivePitchDiameterMm,
          effectiveContactAngleDeg,
          rollingElementDiameterThermMm,
          contactPoints: [],
          assemblyMatrices: {
            outerHousingMatrix,
            innerRingMatrix,
            cageMatrix: outerHousingMatrix,
            loadTransferFrameMatrix,
            rollingElementMatrices: [],
          },
          kinematicSolve: { globalMatrices: {}, transforms: {}, globalGripPoints: {} },
        },
      },
    };

    return {
      verifiedChecksum,
      checksumHex: storedCrc.toString(16).padStart(8, '0'),
      magicHex: `0x${magic.toString(16)}`,
      schemaVersion: version,
      byteLength: bytes.byteLength,
      payload,
    };
  }
}

/**
 * Binární serializační vrstva (`CRDG`) pro archivaci kompletního grafu závislostí (DAG),
 * parametrů a stromové historie revizí včetně kontrolního součtu CRC32.
 */

export const DAG_BINARY_MAGIC = 0x47445243; // 'CRDG' little-endian
export const DAG_BINARY_VERSION = 1;

export type SerializableParameterValue = number | string | boolean;

export interface DagBinaryArchivePayload {
  readonly projectName: string;
  readonly activeBranch: string;
  readonly activeRevisionHash: string;
  readonly parameters: Readonly<Record<string, SerializableParameterValue>>;
  readonly revisions: readonly GraphRevisionSnapshot[];
}

export interface DagBinaryDecodeResult {
  readonly verifiedChecksum: boolean;
  readonly checksumHex: string;
  readonly magicHex: string;
  readonly schemaVersion: number;
  readonly byteLength: number;
  readonly payload: DagBinaryArchivePayload;
}

export class DagGraphBinarySerializer {
  serializeFromGraph(input: {
    readonly projectName: string;
    readonly graph: UnifiedDependencyGraph;
    readonly parameters: Readonly<Record<string, SerializableParameterValue>>;
  }): {
    readonly bytes: Uint8Array;
    readonly checksumHex: string;
  } {
    const active = input.graph.getActiveRevision();
    return this.serialize({
      projectName: input.projectName,
      activeBranch: input.graph.getActiveBranch(),
      activeRevisionHash: active.revisionHash,
      parameters: input.parameters,
      revisions: input.graph.listRevisions(),
    });
  }

  serialize(payload: DagBinaryArchivePayload): {
    readonly bytes: Uint8Array;
    readonly checksumHex: string;
  } {
    const w = new BinaryWriter();

    w.writeUint32(DAG_BINARY_MAGIC);
    w.writeUint32(DAG_BINARY_VERSION);
    w.writeUint32(0);

    w.writeString(payload.projectName);
    w.writeString(payload.activeBranch);
    w.writeString(payload.activeRevisionHash);

    const paramEntries = Object.entries(payload.parameters);
    w.writeUint32(paramEntries.length);
    for (const [key, val] of paramEntries) {
      w.writeString(key);
      if (typeof val === 'number') {
        w.writeUint8(1);
        w.writeFloat64(val);
      } else if (typeof val === 'boolean') {
        w.writeUint8(2);
        w.writeUint8(val ? 1 : 0);
      } else {
        w.writeUint8(3);
        w.writeString(String(val));
      }
    }

    w.writeUint32(payload.revisions.length);
    for (const rev of payload.revisions) {
      w.writeString(rev.revisionHash);
      w.writeString(rev.parentRevisionHash ?? '');
      w.writeString(rev.branchName);
      w.writeString(rev.label);
      w.writeString(rev.createdAtIso);

      const nodeList = Object.values(rev.nodes);
      w.writeUint32(nodeList.length);
      for (const n of nodeList) {
        w.writeString(n.id);
        w.writeString(n.kind);
        w.writeString(n.label);
        w.writeUint8(n.approximate ? 1 : 0);
        w.writeUint8(rev.effectiveApproximateByNode[n.id] ? 1 : 0);
        w.writeString(rev.nodeStatuses[n.id] ?? 'current');
        w.writeUint32(n.dependsOn.length);
        for (const dep of n.dependsOn) {
          w.writeString(dep);
        }
        w.writeString(JSON.stringify(n.payload));
        w.writeString(JSON.stringify(n.provenance));
      }
    }

    const bytes = w.finalizeWithChecksum();
    const crc = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
      8,
      true,
    );
    return {
      bytes,
      checksumHex: crc.toString(16).padStart(8, '0'),
    };
  }

  deserialize(bytes: Uint8Array): DagBinaryDecodeResult {
    if (bytes.byteLength < 12) {
      throw new Error('Binární archiv DAGu je příliš krátký nebo poškozený.');
    }
    const r = new BinaryReader(bytes);
    const magic = r.readUint32();
    if (magic !== DAG_BINARY_MAGIC) {
      throw new Error(
        `Neplatná signatura DAG archivu: očekáváno CRDG, nalezeno 0x${magic.toString(16)}.`,
      );
    }
    const version = r.readUint32();
    const storedCrc = r.readUint32();
    const computedCrc = crc32Bytes(bytes.subarray(12));
    const verifiedChecksum = storedCrc === computedCrc;
    if (!verifiedChecksum) {
      throw new Error(
        `Selhalo ověření CRC32 kontrolního součtu DAG archivu (${storedCrc.toString(16)} !== ${computedCrc.toString(16)}).`,
      );
    }

    const projectName = r.readString();
    const activeBranch = r.readString();
    const activeRevisionHash = r.readString();

    const paramCount = r.readUint32();
    const parameters: Record<string, SerializableParameterValue> = {};
    for (let i = 0; i < paramCount; i += 1) {
      const key = r.readString();
      const tag = r.readUint8();
      if (tag === 1) {
        parameters[key] = r.readFloat64();
      } else if (tag === 2) {
        parameters[key] = r.readUint8() === 1;
      } else {
        parameters[key] = r.readString();
      }
    }

    const revCount = r.readUint32();
    const revisions: GraphRevisionSnapshot[] = [];
    for (let rIdx = 0; rIdx < revCount; rIdx += 1) {
      const revisionHash = r.readString();
      const parentRaw = r.readString();
      const parentRevisionHash = parentRaw.length > 0 ? parentRaw : null;
      const branchName = r.readString();
      const label = r.readString();
      const createdAtIso = r.readString();

      const nodeCount = r.readUint32();
      const nodes: Record<string, DagNode> = {};
      const nodeStatuses: Record<string, DerivedNodeStatus> = {};
      const effectiveApproximateByNode: Record<string, boolean> = {};

      for (let nIdx = 0; nIdx < nodeCount; nIdx += 1) {
        const id = r.readString();
        const kind = r.readString() as DagNodeKind;
        const nLabel = r.readString();
        const approximate = r.readUint8() === 1;
        const effectiveApprox = r.readUint8() === 1;
        const status = r.readString() as DerivedNodeStatus;
        const depCount = r.readUint32();
        const dependsOn: string[] = [];
        for (let d = 0; d < depCount; d += 1) {
          dependsOn.push(r.readString());
        }
        const payload = JSON.parse(r.readString()) as Readonly<Record<string, unknown>>;
        const provenance = JSON.parse(r.readString()) as DagNodeProvenance;

        nodes[id] = {
          id,
          kind,
          label: nLabel,
          dependsOn,
          payload,
          approximate,
          provenance,
        };
        nodeStatuses[id] = status;
        effectiveApproximateByNode[id] = effectiveApprox;
      }

      revisions.push({
        revisionHash,
        parentRevisionHash,
        branchName,
        label,
        nodes,
        nodeStatuses,
        effectiveApproximateByNode,
        createdAtIso,
      });
    }

    return {
      verifiedChecksum,
      checksumHex: storedCrc.toString(16).padStart(8, '0'),
      magicHex: `0x${magic.toString(16)}`,
      schemaVersion: version,
      byteLength: bytes.byteLength,
      payload: {
        projectName,
        activeBranch,
        activeRevisionHash,
        parameters,
        revisions,
      },
    };
  }
}

export interface RevisionCheckpointNode {
  readonly checkpointId: string;
  readonly revisionHash: string;
  readonly parentCheckpointId: string | null;
  readonly branchName: string;
  readonly label: string;
  readonly createdAtIso: string;
  readonly parametersSnapshot: Readonly<Record<string, SerializableParameterValue>>;
}

/**
 * Stromová správa revizí (Non-linear Revision Tree) umožňující vytvářet pojmenované
 * kontrolní body (checkpoints), nelineární větvení variant a okamžité přepínání větví.
 */
export class NonLinearRevisionHistoryManager {
  private readonly graph: UnifiedDependencyGraph;
  private readonly checkpoints = new Map<string, RevisionCheckpointNode>();
  private activeCheckpointId: string;
  private seq = 0;

  constructor(
    graph: UnifiedDependencyGraph,
    initialParameters: Readonly<Record<string, SerializableParameterValue>> = {},
    initialLabel = 'Výchozí kontrolní bod',
  ) {
    this.graph = graph;
    const active = graph.getActiveRevision();
    const id = 'CHK-0001';
    this.seq = 1;
    this.checkpoints.set(id, {
      checkpointId: id,
      revisionHash: active.revisionHash,
      parentCheckpointId: null,
      branchName: graph.getActiveBranch(),
      label: initialLabel,
      createdAtIso: active.createdAtIso,
      parametersSnapshot: { ...initialParameters },
    });
    this.activeCheckpointId = id;
  }

  createCheckpoint(
    label: string,
    parametersSnapshot: Readonly<Record<string, SerializableParameterValue>>,
    updatedNode?: DagNode,
  ): RevisionCheckpointNode {
    if (updatedNode) {
      this.graph.updateNode(updatedNode, label);
    }
    const rev = this.graph.getActiveRevision();
    this.seq += 1;
    const checkpointId = `CHK-${String(this.seq).padStart(4, '0')}`;
    const node: RevisionCheckpointNode = {
      checkpointId,
      revisionHash: rev.revisionHash,
      parentCheckpointId: this.activeCheckpointId,
      branchName: this.graph.getActiveBranch(),
      label,
      createdAtIso: new Date().toISOString(),
      parametersSnapshot: { ...parametersSnapshot },
    };
    this.checkpoints.set(checkpointId, node);
    this.activeCheckpointId = checkpointId;
    return node;
  }

  branchFromCheckpoint(
    checkpointId: string,
    newBranchName: string,
    label?: string,
  ): RevisionCheckpointNode {
    const base = this.checkpoints.get(checkpointId);
    if (!base) {
      throw new Error(`Kontrolní bod "${checkpointId}" ve stromu revizí neexistuje.`);
    }
    this.graph.branchFrom(base.revisionHash, newBranchName);
    this.seq += 1;
    const nextId = `CHK-${String(this.seq).padStart(4, '0')}`;
    const branchNode: RevisionCheckpointNode = {
      checkpointId: nextId,
      revisionHash: base.revisionHash,
      parentCheckpointId: base.checkpointId,
      branchName: newBranchName,
      label: label ?? `Větev ${newBranchName} z ${base.checkpointId}`,
      createdAtIso: new Date().toISOString(),
      parametersSnapshot: { ...base.parametersSnapshot },
    };
    this.checkpoints.set(nextId, branchNode);
    this.activeCheckpointId = nextId;
    return branchNode;
  }

  checkoutCheckpoint(checkpointId: string): {
    readonly checkpoint: RevisionCheckpointNode;
    readonly revision: GraphRevisionSnapshot;
  } {
    const target = this.checkpoints.get(checkpointId);
    if (!target) {
      throw new Error(`Kontrolní bod "${checkpointId}" neexistuje.`);
    }
    const revision = this.graph.checkoutRevision(target.revisionHash);
    this.activeCheckpointId = target.checkpointId;
    return { checkpoint: target, revision };
  }

  getActiveCheckpoint(): RevisionCheckpointNode {
    return this.checkpoints.get(this.activeCheckpointId)!;
  }

  listCheckpoints(): readonly RevisionCheckpointNode[] {
    return [...this.checkpoints.values()];
  }

  getBranchTreeEdges(): readonly {
    readonly fromCheckpointId: string | null;
    readonly toCheckpointId: string;
    readonly branchName: string;
  }[] {
    return [...this.checkpoints.values()].map((c) => ({
      fromCheckpointId: c.parentCheckpointId,
      toCheckpointId: c.checkpointId,
      branchName: c.branchName,
    }));
  }
}

