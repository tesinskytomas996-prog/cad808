import * as THREE from 'three';
import type { MeshMaterialKey } from '../kernel/meshTypes';

export interface MaterialLibrary {
  readonly byKey: Record<MeshMaterialKey, THREE.MeshStandardMaterial>;
  readonly edgeMaterial: THREE.LineBasicMaterial;
  setWireframe(enabled: boolean): void;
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

    // Deterministické jemné broušené drážky bez náhodného šumu mezi spuštěními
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

export function createMaterialLibrary(maxAnisotropy: number): MaterialLibrary {
  const brushedBump = createBrushedBumpTexture();
  brushedBump.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));

  const byKey: Record<MeshMaterialKey, THREE.MeshStandardMaterial> = {
    'aluminum-brushed': new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c3ccd4'),
      metalness: 0.78,
      roughness: 0.34,
      bumpMap: brushedBump,
      bumpScale: 0.08,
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
    dispose(): void {
      (Object.keys(byKey) as MeshMaterialKey[]).forEach((key) => {
        byKey[key].dispose();
      });
      edgeMaterial.dispose();
      brushedBump.dispose();
    },
  };
}
