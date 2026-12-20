import * as THREE from 'three';
import type { MeshMaterialKey } from '../kernel/meshTypes';

export interface ProfileFinishSpec {
  readonly colorHex: string;
  readonly metalness: number;
  readonly roughness: number;
  readonly isWoodgrain?: boolean;
  readonly woodGrainAccentHex?: string;
}

export interface GlassFinishSpec {
  readonly colorHex: string;
  readonly opacity: number;
  readonly roughness: number;
}

export interface MaterialLibrary {
  readonly byKey: Record<MeshMaterialKey, THREE.MeshStandardMaterial>;
  readonly edgeMaterial: THREE.LineBasicMaterial;
  setWireframe(enabled: boolean): void;
  setProfileFinish(finish: ProfileFinishSpec): void;
  setInteriorFinish(finish: ProfileFinishSpec): void;
  setGlassFinish(finish: GlassFinishSpec): void;
  setClippingPlanes(planes: readonly THREE.Plane[]): void;
  dispose(): void;
}

function createBrushedBumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);

    for (let y = 0; y < size; y += 1) {
      const wave = Math.sin(y * 0.73) * 18 + Math.sin(y * 2.11) * 9 + Math.cos(y * 4.37) * 5;
      const tone = Math.max(90, Math.min(165, Math.round(128 + wave)));
      ctx.fillStyle = `rgb(${tone}, ${tone}, ${tone})`;
      ctx.fillRect(0, y, size, 1);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.needsUpdate = true;
  return texture;
}

function createWoodgrainTexture(baseHex: string, accentHex: string): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = accentHex;
    for (let i = 0; i < 42; i += 1) {
      const yBase = (i / 42) * size;
      ctx.globalAlpha = 0.22 + (Math.sin(i * 1.9) * 0.5 + 0.5) * 0.3;
      ctx.beginPath();
      ctx.moveTo(0, yBase);
      for (let x = 0; x <= size; x += 16) {
        const wave = Math.sin((x / size) * Math.PI * 2 + i * 0.7) * (2.5 + (i % 4));
        ctx.lineTo(x, yBase + wave);
      }
      ctx.lineWidth = 1.6 + (i % 3) * 0.9;
      ctx.strokeStyle = accentHex;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.needsUpdate = true;
  return tex;
}

export function createMaterialLibrary(maxAnisotropy: number): MaterialLibrary {
  const brushedBump = createBrushedBumpTexture();
  const anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  brushedBump.anisotropy = anisotropy;
  const woodTexCache = new Map<string, THREE.CanvasTexture>();

  const getWoodTex = (finish: ProfileFinishSpec): THREE.CanvasTexture => {
    const key = `${finish.colorHex}|${finish.woodGrainAccentHex ?? '#2b1b12'}`;
    let tex = woodTexCache.get(key);
    if (!tex) {
      tex = createWoodgrainTexture(finish.colorHex, finish.woodGrainAccentHex ?? '#2b1b12');
      tex.anisotropy = anisotropy;
      woodTexCache.set(key, tex);
    }
    return tex;
  };

  const applyFinishToMat = (
    mat: THREE.MeshStandardMaterial,
    finish: ProfileFinishSpec,
    metalBoost = 0,
    roughDelta = 0,
  ) => {
    if (finish.isWoodgrain) {
      mat.color.set('#ffffff');
      mat.map = getWoodTex(finish);
      mat.metalness = 0.04;
      mat.roughness = 0.62;
    } else {
      mat.map = null;
      mat.color.set(finish.colorHex);
      mat.metalness = Math.min(0.95, finish.metalness + metalBoost);
      mat.roughness = Math.max(0.18, finish.roughness + roughDelta);
    }
    mat.needsUpdate = true;
  };

  const byKey: Record<MeshMaterialKey, THREE.MeshStandardMaterial> = {
    'aluminum-brushed': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c3ccd4'),
      metalness: 0.78,
      roughness: 0.34,
      bumpMap: brushedBump,
      bumpScale: 0.08,
    }),
    'aluminum-interior': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#eceef0'),
      metalness: 0.14,
      roughness: 0.42,
      bumpMap: brushedBump,
      bumpScale: 0.05,
    }),
    'steel-anodized': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2c3a48'),
      metalness: 0.35,
      roughness: 0.62,
      bumpMap: brushedBump,
      bumpScale: 0.05,
    }),
    'steel-machined': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#dce2e8'),
      metalness: 0.92,
      roughness: 0.22,
      bumpMap: brushedBump,
      bumpScale: 0.04,
    }),
    brass: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c89c4c'),
      metalness: 0.88,
      roughness: 0.26,
      bumpMap: brushedBump,
      bumpScale: 0.05,
    }),
    'polymer-slate': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#495562'),
      metalness: 0.08,
      roughness: 0.78,
    }),
    'glass-clear': new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#9fd0ee'),
      metalness: 0.04,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      reflectivity: 0.9,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 1.45,
    }),
    'gasket-epdm': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#181c22'),
      metalness: 0.02,
      roughness: 0.92,
    }),
    'handle-steel': new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#e8edf2'),
      metalness: 0.95,
      roughness: 0.16,
      clearcoat: 0.25,
      clearcoatRoughness: 0.2,
      bumpMap: brushedBump,
      bumpScale: 0.03,
    }),
    'alert-collision': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#dc2626'),
      emissive: new THREE.Color('#991b1b'),
      emissiveIntensity: 0.48,
      metalness: 0.22,
      roughness: 0.38,
    }),
    'wall-plaster': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#d7d2c9'),
      metalness: 0.0,
      roughness: 0.94,
    }),
    'sill-aluminum': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#8e98a4'),
      metalness: 0.72,
      roughness: 0.36,
      bumpMap: brushedBump,
      bumpScale: 0.05,
    }),
    'blind-slat': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2c333c'),
      metalness: 0.62,
      roughness: 0.42,
    }),
    'anchor-steel': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#9ca6b0'),
      metalness: 0.88,
      roughness: 0.3,
    }),
    'insect-screen': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1f262e'),
      metalness: 0.12,
      roughness: 0.88,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };

  const edgeMaterial = new THREE.LineBasicMaterial({
    color: new THREE.Color('#16202a'),
    transparent: true,
    opacity: 0.52,
  });

  return {
    byKey,
    edgeMaterial,
    setWireframe(enabled: boolean): void {
      (Object.keys(byKey) as MeshMaterialKey[]).forEach((key) => {
        byKey[key].wireframe = enabled;
      });
    },
    setProfileFinish(finish: ProfileFinishSpec): void {
      applyFinishToMat(byKey['aluminum-brushed'], finish, 0, 0);
      applyFinishToMat(byKey['steel-machined'], finish, finish.isWoodgrain ? 0 : 0.05, -0.04);
    },
    setInteriorFinish(finish: ProfileFinishSpec): void {
      applyFinishToMat(byKey['aluminum-interior'], finish, 0, 0);
    },
    setGlassFinish(finish: GlassFinishSpec): void {
      const glassMat = byKey['glass-clear'] as THREE.MeshPhysicalMaterial;
      glassMat.color.set(finish.colorHex);
      glassMat.opacity = finish.opacity;
      glassMat.roughness = finish.roughness;
      glassMat.needsUpdate = true;
    },
    setClippingPlanes(planes: readonly THREE.Plane[]): void {
      const list = planes.length > 0 ? [...planes] : null;
      (Object.keys(byKey) as MeshMaterialKey[]).forEach((key) => {
        byKey[key].clippingPlanes = list;
        byKey[key].clipShadows = list !== null;
        byKey[key].needsUpdate = true;
      });
      edgeMaterial.clippingPlanes = list;
      edgeMaterial.needsUpdate = true;
    },
    dispose(): void {
      (Object.keys(byKey) as MeshMaterialKey[]).forEach((key) => {
        byKey[key].dispose();
      });
      for (const tex of woodTexCache.values()) {
        tex.dispose();
      }
      woodTexCache.clear();
      edgeMaterial.dispose();
      brushedBump.dispose();
    },
  };
}
