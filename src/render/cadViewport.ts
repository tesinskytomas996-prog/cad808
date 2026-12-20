import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { SceneMeshPacket } from '../kernel/meshTypes';
import { HighlightLayer } from './highlightLayer';
import { createMaterialLibrary, type MaterialLibrary } from './materials';
import { buildRenderPart, disposeRenderPart, type BuiltRenderPart } from './meshFactory';
import { ScenePicker } from './picker';
import type {
  CameraPreset,
  HighlightState,
  PickResult,
  RenderOptions,
  ScalarFieldOverlayData,
  ToolpathPreviewSegment,
  ViewportSnapshot,
} from './types';

const _boxSize = new THREE.Vector3();
const _boxCenter = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2');
  if (!gl) {
    return true;
  }
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.08,
      size / 2,
      size / 2,
      size * 0.5,
    );
    gradient.addColorStop(0, 'rgba(20, 30, 42, 0.36)');
    gradient.addColorStop(0.55, 'rgba(20, 30, 42, 0.14)');
    gradient.addColorStop(1, 'rgba(20, 30, 42, 0.0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Three.js renderovací vrstva.
 * Přijímá VÝHRADNĚ hotové trojúhelníkové sítě (SceneMeshPacket).
 * Renderuje jen na vyžádání (při změně kamery, sítě nebo zvýraznění).
 * Nezná parametrický model, výrazy ani OpenCascade operace.
 */
export class CadViewport {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly materials: MaterialLibrary;
  private readonly picker = new ScenePicker();
  private readonly highlightLayer = new HighlightLayer();
  private readonly modelGroup = new THREE.Group();
  private readonly edgesGroup = new THREE.Group();
  private readonly gridGroup = new THREE.Group();
  private readonly toolpathGroup = new THREE.Group();
  private readonly scalarFieldGroup = new THREE.Group();
  private readonly contactShadow: THREE.Mesh;
  private readonly contactShadowTexture: THREE.CanvasTexture;
  private floorMesh: THREE.Mesh | null = null;
  private majorGrid: THREE.GridHelper | null = null;
  private minorGrid: THREE.GridHelper | null = null;
  private hasFittedOverlay = false;
  private readonly envTarget: THREE.WebGLRenderTarget;
  private readonly isSoftwareGl: boolean;
  private readonly resizeObserver: ResizeObserver;
  private readonly pickListeners = new Set<(pick: PickResult | null) => void>();
  private readonly cameraListeners = new Set<(dir: readonly [number, number, number]) => void>();
  private readonly coordsListeners = new Set<(coords: readonly [number, number, number]) => void>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly tmpHit = new THREE.Vector3();
  private readonly tmpNdc = new THREE.Vector2();
  private navMode: 'fusion' | 'autocad' = 'fusion';
  private shiftHeld = false;
  private lastMmbDownMs = 0;

  private activeParts: BuiltRenderPart[] = [];
  private highlightState: HighlightState = {
    selectedPartId: null,
    selectedFaceId: null,
    selectedEdgeId: null,
    hoveredPartId: null,
    hoveredFaceId: null,
    hoveredEdgeId: null,
  };

  private options: RenderOptions = {
    showEdges: true,
    wireframe: false,
    showGrid: true,
    selectionMode: 'auto',
  };

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private disposed = false;
  private contextLost = false;

  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastHoverCheck = 0;

  private transitionActive = false;
  private lastTransitionTime = 0;
  private modelRadius = 72;
  private modelCenterY = 18;
  private partCount = 0;
  private triangleCount = 0;
  private hasInitialFit = false;
  private lastDocumentId: string | null = null;
  private readonly onSnapshot?: (snapshot: ViewportSnapshot) => void;

  constructor(container: HTMLElement, onSnapshot?: (snapshot: ViewportSnapshot) => void) {
    this.container = container;
    this.onSnapshot = onSnapshot;
    this.isSoftwareGl = detectSoftwareGl();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#dfe6ed');
    this.scene.fog = new THREE.Fog('#dfe6ed', 280, 740);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(36, width / height, 1, 2500);
    this.camera.position.set(145, 112, 162);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'cad-webgl-canvas');
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envTarget.texture;
    pmrem.dispose();

    this.materials = createMaterialLibrary(this.renderer.capabilities.getMaxAnisotropy());

    this.setupLights();
    this.setupGridAndAxes();

    this.contactShadowTexture = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.9,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.position.y = 0.08;
    this.scene.add(this.contactShadow);

    this.scene.add(this.gridGroup);
    this.scene.add(this.modelGroup);
    this.scene.add(this.edgesGroup);
    this.scene.add(this.toolpathGroup);
    this.scene.add(this.scalarFieldGroup);
    this.scene.add(this.highlightLayer.group);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = true;
    this.controls.minDistance = 30;
    this.controls.maxDistance = 900;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.target.set(0, this.modelCenterY, 0);
    this.controls.addEventListener('change', this.handleControlsChange);
    this.controls.addEventListener('start', this.handleControlsStart);
    this.applyNavigationMode();

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
    window.addEventListener('keydown', this.handleKeyChange);
    window.addEventListener('keyup', this.handleKeyChange);

    this.resizeObserver = new ResizeObserver(this.handleResize);
    this.resizeObserver.observe(container);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.emitSnapshot();
    this.requestRender();
  }

  onPick(listener: (pick: PickResult | null) => void): () => void {
    this.pickListeners.add(listener);
    return () => {
      this.pickListeners.delete(listener);
    };
  }

  onCameraDirection(listener: (dir: readonly [number, number, number]) => void): () => void {
    this.cameraListeners.add(listener);
    listener(this.getCameraDirection());
    return () => {
      this.cameraListeners.delete(listener);
    };
  }

  onPointerCoords(listener: (coords: readonly [number, number, number]) => void): () => void {
    this.coordsListeners.add(listener);
    return () => {
      this.coordsListeners.delete(listener);
    };
  }

  getCameraDirection(): readonly [number, number, number] {
    const vec = new THREE.Vector3()
      .subVectors(this.camera.position, this.controls.target)
      .normalize();
    return [vec.x, vec.y, vec.z];
  }

  setTheme(theme: 'light' | 'dark'): void {
    const isDark = theme === 'dark';
    const bg = isDark ? '#161b22' : '#dfe6ed';
    this.scene.background = new THREE.Color(bg);
    this.scene.fog = new THREE.Fog(bg, 380, 960);
    this.renderer.toneMappingExposure = isDark ? 1.18 : 1.08;

    if (this.floorMesh) {
      const mat = this.floorMesh.material as THREE.MeshStandardMaterial;
      mat.color.set(isDark ? '#1b222c' : '#d8e1e9');
      mat.needsUpdate = true;
    }

    const rebuildGridColor = (
      grid: THREE.GridHelper | null,
      centerColor: string,
      lineColor: string,
    ) => {
      if (!grid) return;
      const mats = Array.isArray(grid.material) ? grid.material : [grid.material];
      const colors = grid.geometry.getAttribute('color');
      if (!colors) return;
      const cCenter = new THREE.Color(centerColor);
      const cLine = new THREE.Color(lineColor);
      // Center lines sit near x=0 or z=0; update vertex colors directly without recreating geometry.
      const pos = grid.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) {
        const isCenter = Math.abs(pos.getX(i)) < 1e-3 || Math.abs(pos.getZ(i)) < 1e-3;
        const c = isCenter ? cCenter : cLine;
        colors.setXYZ(i, c.r, c.g, c.b);
      }
      colors.needsUpdate = true;
      mats.forEach((m) => {
        m.needsUpdate = true;
      });
    };

    rebuildGridColor(
      this.majorGrid,
      isDark ? '#3a4658' : '#98a8b8',
      isDark ? '#27303e' : '#becad5',
    );
    rebuildGridColor(
      this.minorGrid,
      isDark ? '#242c39' : '#cad4de',
      isDark ? '#1f2631' : '#d0d9e2',
    );

    this.requestRender();
  }

  setNavigationMode(mode: 'fusion' | 'autocad'): void {
    this.navMode = mode;
    this.applyNavigationMode();
  }

  setCameraDirection(dx: number, dy: number, dz: number): void {
    const dir = new THREE.Vector3(dx, dy, dz).normalize();
    const dist = Math.max(this.modelRadius * 2.95, 70);
    _targetLook.set(0, this.modelCenterY, 0);
    _targetPos.copy(_targetLook).addScaledVector(dir, dist);
    if (this.isSoftwareGl) {
      this.camera.position.copy(_targetPos);
      this.controls.target.copy(_targetLook);
      this.controls.update();
      this.transitionActive = false;
      this.emitCameraDirection();
      this.requestRender();
      return;
    }
    this.transitionActive = true;
    this.lastTransitionTime = performance.now();
    this.requestRender();
  }

  rotateCameraStep(dAzimuthDeg: number, dPolarDeg: number): void {
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    const sph = new THREE.Spherical().setFromVector3(offset);
    sph.theta += THREE.MathUtils.degToRad(dAzimuthDeg);
    sph.phi = THREE.MathUtils.clamp(
      sph.phi + THREE.MathUtils.degToRad(dPolarDeg),
      0.08,
      Math.PI * 0.495,
    );
    offset.setFromSpherical(sph);
    _targetLook.copy(this.controls.target);
    _targetPos.copy(_targetLook).add(offset);
    this.camera.position.copy(_targetPos);
    this.controls.update();
    this.emitCameraDirection();
    this.requestRender();
  }

  zoomBy(factor: number): void {
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    offset.multiplyScalar(THREE.MathUtils.clamp(factor, 0.25, 4));
    const len = THREE.MathUtils.clamp(offset.length(), this.controls.minDistance, this.controls.maxDistance);
    offset.setLength(len);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
    this.emitCameraDirection();
    this.requestRender();
  }

  zoomExtents(): void {
    this.setCameraPreset('iso');
  }

  setHighlight(next: Partial<HighlightState>): void {
    this.highlightState = { ...this.highlightState, ...next };
    this.highlightLayer.apply(this.highlightState);
    this.requestRender();
  }

  setMeshScene(packet: SceneMeshPacket): void {
    this.clearModelGroups();

    this.activeParts = packet.parts.map((part) => {
      const built = buildRenderPart(part, this.materials, !this.isSoftwareGl);
      this.modelGroup.add(built.mesh);
      this.edgesGroup.add(built.edgeLines);
      return built;
    });

    this.picker.setParts(this.activeParts);
    this.highlightLayer.setParts(this.activeParts);
    this.highlightLayer.apply(this.highlightState);

    const [minX, minY, minZ] = packet.bounds.min;
    const [maxX, maxY, maxZ] = packet.bounds.max;
    _boxSize.set(Math.max(10, maxX - minX), Math.max(10, maxY - minY), Math.max(10, maxZ - minZ));
    _boxCenter.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);

    this.contactShadow.position.set(_boxCenter.x, 0.08, _boxCenter.z);
    this.contactShadow.scale.set(_boxSize.x * 1.45, 1, _boxSize.z * 1.85);

    this.modelRadius = Math.max(38, _boxSize.length() * 0.52);
    this.modelCenterY = _boxCenter.y;
    this.partCount = packet.parts.length;
    this.triangleCount = packet.totalTriangles;

    this.applyRenderOptions();

    const docChanged = this.lastDocumentId !== null && this.lastDocumentId !== packet.documentId;
    this.lastDocumentId = packet.documentId;

    if (!this.hasInitialFit || docChanged) {
      this.hasInitialFit = true;
      this.snapToPreset('iso');
    }

    this.emitSnapshot();
    this.requestRender();
  }

  setOptions(next: Partial<RenderOptions>): void {
    this.options = { ...this.options, ...next };
    this.applyRenderOptions();
    this.requestRender();
  }

  /**
   * Zobrazí simulaci dráhy nástroje (barevně rozlišené pojezdy: rychloposuv, přísuv, řez, odjezd).
   * Volitelný `visibleCount` umožňuje krokový backplot s aktivním ukazatelem polohy nástroje.
   * Renderovací vrstva nezná CAM logiku — přijímá jen prosté úsečky.
   */
  setToolpathPreview(segments: readonly ToolpathPreviewSegment[], visibleCount?: number): void {
    this.clearToolpathPreview();
    if (segments.length === 0) {
      this.requestRender();
      return;
    }

    const limit =
      visibleCount === undefined
        ? segments.length
        : Math.max(0, Math.min(segments.length, Math.floor(visibleCount)));

    const buckets: Record<ToolpathPreviewSegment['kind'], number[]> = {
      rapid: [],
      plunge: [],
      cut: [],
      retract: [],
    };
    const pendingRapid: number[] = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]!;
      if (i < limit) {
        buckets[seg.kind].push(
          seg.from[0], seg.from[1], seg.from[2],
          seg.to[0], seg.to[1], seg.to[2],
        );
      } else if (seg.kind === 'rapid') {
        pendingRapid.push(
          seg.from[0], seg.from[1], seg.from[2],
          seg.to[0], seg.to[1], seg.to[2],
        );
      }
    }

    const addBucket = (
      coords: number[],
      color: number,
      dashed: boolean,
      opacity = 0.95,
    ) => {
      if (coords.length === 0) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
      const mat = dashed
        ? new THREE.LineDashedMaterial({ color, dashSize: 2.5, gapSize: 1.5, transparent: true, opacity })
        : new THREE.LineBasicMaterial({ color, transparent: true, opacity });
      const lines = new THREE.LineSegments(geo, mat);
      if (dashed) lines.computeLineDistances();
      this.toolpathGroup.add(lines);
    };

    addBucket(pendingRapid, 0x94a3b8, true, 0.28); // budoucí rychloposuvy jemně šedě
    addBucket(buckets.rapid, 0xf59e0b, true, 0.98); // oranžový čárkovaný rychloposuv
    addBucket(buckets.retract, 0x64748b, true, 0.85); // šedý čárkovaný odjezd
    addBucket(buckets.plunge, 0xef4444, false, 0.98); // červený přísuv Z
    addBucket(buckets.cut, 0x10b981, false, 0.98); // zelený pracovní řez

    if (limit > 0) {
      const tip = segments[limit - 1]!.to;
      const sphereGeo = new THREE.SphereGeometry(1.8, 12, 12);
      const sphereMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
      const marker = new THREE.Mesh(sphereGeo, sphereMat);
      marker.position.set(tip[0], tip[1], tip[2]);
      this.toolpathGroup.add(marker);
    }

    this.requestRender();
  }

  clearToolpathPreview(): void {
    this.toolpathGroup.traverse((child) => {
      if (child instanceof THREE.LineSegments || child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
    this.toolpathGroup.clear();
  }

  /**
   * Vykreslí barevnou mapu skalárního pole (např. napětí / deformace) nad trojúhelníkovou sítí.
   * Barevná škála: modrá (min) → tyrkysová → zelená → žlutá → červená (max).
   */
  setScalarFieldOverlay(overlay: ScalarFieldOverlayData): void {
    this.clearScalarFieldOverlay();
    const vertexCount = Math.floor(overlay.positions.length / 3);
    if (vertexCount === 0 || overlay.indices.length === 0) {
      this.requestRender();
      return;
    }

    const deformed = new Float32Array(overlay.positions.length);
    const scale = Number.isFinite(overlay.deformationScale) ? overlay.deformationScale : 0;
    for (let i = 0; i < overlay.positions.length; i += 1) {
      deformed[i] = (overlay.positions[i] ?? 0) + (overlay.displacementVectors[i] ?? 0) * scale;
    }

    const colors = new Float32Array(vertexCount * 3);
    const range = Math.max(1e-9, overlay.maxValue - overlay.minValue);
    const color = new THREE.Color();
    for (let i = 0; i < vertexCount; i += 1) {
      const v = overlay.values[i] ?? overlay.minValue;
      const t = THREE.MathUtils.clamp((v - overlay.minValue) / range, 0, 1);
      // Hue 0.66 (modrá) → 0.0 (červená)
      color.setHSL((1 - t) * 0.66, 0.9, 0.52);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(deformed, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(new THREE.BufferAttribute(overlay.indices, 1));
    geo.computeVertexNormals();

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
    });
    const mesh = new THREE.Mesh(geo, mat);
    this.scalarFieldGroup.add(mesh);

    const wireMat = new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      wireframe: true,
      transparent: true,
      opacity: 0.22,
    });
    this.scalarFieldGroup.add(new THREE.Mesh(geo, wireMat));

    if (!this.hasFittedOverlay) {
      geo.computeBoundingBox();
      const bbox = geo.boundingBox;
      if (bbox) {
        bbox.getCenter(_boxCenter);
        bbox.getSize(_boxSize);
        const radius = Math.max(40, _boxSize.length() * 0.55);
        const dist = radius * 2.1;
        this.camera.far = Math.max(2500, dist * 4);
        this.camera.updateProjectionMatrix();
        this.controls.maxDistance = Math.max(900, dist * 3);
        if (this.scene.fog instanceof THREE.Fog) {
          this.scene.fog.near = Math.max(380, dist * 1.6);
          this.scene.fog.far = Math.max(960, dist * 4);
        }
        this.controls.target.copy(_boxCenter);
        this.camera.position.set(
          _boxCenter.x + dist * 0.45,
          _boxCenter.y + dist * 0.35,
          _boxCenter.z + dist * 0.85,
        );
        this.controls.update();
        this.emitCameraDirection();
        this.hasFittedOverlay = true;
      }
    }

    this.requestRender();
  }

  clearScalarFieldOverlay(): void {
    const hadChildren = this.scalarFieldGroup.children.length > 0;
    const disposedGeometries = new Set<THREE.BufferGeometry>();
    this.scalarFieldGroup.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        if (!disposedGeometries.has(child.geometry)) {
          child.geometry.dispose();
          disposedGeometries.add(child.geometry);
        }
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
    this.scalarFieldGroup.clear();
    if (hadChildren && this.hasFittedOverlay) {
      this.hasFittedOverlay = false;
      this.camera.far = 2500;
      this.camera.updateProjectionMatrix();
      this.controls.maxDistance = 900;
      if (this.scene.fog instanceof THREE.Fog) {
        this.scene.fog.near = 380;
        this.scene.fog.far = 960;
      }
      this.snapToPreset('iso');
    }
  }

  setCameraPreset(preset: CameraPreset): void {
    this.computePresetPose(preset, _targetPos, _targetLook);
    if (this.isSoftwareGl) {
      this.camera.position.copy(_targetPos);
      this.controls.target.copy(_targetLook);
      this.controls.update();
      this.transitionActive = false;
      this.requestRender();
      return;
    }
    this.transitionActive = true;
    this.lastTransitionTime = performance.now();
    this.requestRender();
  }

  dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('change', this.handleControlsChange);
    this.controls.removeEventListener('start', this.handleControlsStart);
    this.controls.dispose();

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.handlePointerDown);
    canvas.removeEventListener('pointerup', this.handlePointerUp);
    canvas.removeEventListener('pointermove', this.handlePointerMove);
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    window.removeEventListener('keydown', this.handleKeyChange);
    window.removeEventListener('keyup', this.handleKeyChange);

    this.clearModelGroups();
    this.clearToolpathPreview();
    this.clearScalarFieldOverlay();
    this.highlightLayer.dispose();
    this.gridGroup.traverse((child) => {
      if (
        child instanceof THREE.LineSegments ||
        child instanceof THREE.Line ||
        child instanceof THREE.Mesh
      ) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
    this.contactShadow.geometry.dispose();
    (this.contactShadow.material as THREE.Material).dispose();
    this.contactShadowTexture.dispose();
    this.materials.dispose();
    this.envTarget.dispose();
    this.pickListeners.clear();
    this.cameraListeners.clear();
    this.coordsListeners.clear();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight('#d6e5f5', '#8f9aa6', 0.95);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight('#fff2df', 2.15);
    key.position.set(160, 220, 145);
    if (!this.isSoftwareGl) {
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.left = -150;
      key.shadow.camera.right = 150;
      key.shadow.camera.top = 150;
      key.shadow.camera.bottom = -150;
      key.shadow.camera.near = 40;
      key.shadow.camera.far = 520;
      key.shadow.bias = -0.0005;
      key.shadow.normalBias = 0.04;
    }
    this.scene.add(key);

    const rim = new THREE.DirectionalLight('#c8ddf7', 0.95);
    rim.position.set(-150, 95, -160);
    this.scene.add(rim);
  }

  private setupGridAndAxes(): void {
    const floorGeo = new THREE.PlaneGeometry(2400, 2400);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#d8e1e9'),
      roughness: 0.96,
      metalness: 0.0,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.15;
    floor.receiveShadow = !this.isSoftwareGl;
    this.floorMesh = floor;
    this.gridGroup.add(floor);

    const majorGrid = new THREE.GridHelper(1200, 24, '#98a8b8', '#becad5');
    majorGrid.position.y = -0.02;
    this.majorGrid = majorGrid;
    this.gridGroup.add(majorGrid);

    const minorGrid = new THREE.GridHelper(1200, 120, '#cad4de', '#d0d9e2');
    minorGrid.position.y = -0.04;
    this.minorGrid = minorGrid;
    this.gridGroup.add(minorGrid);

    const axisLen = 44;
    const makeAxis = (to: [number, number, number], color: string) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0.25, 0),
        new THREE.Vector3(to[0], to[1], to[2]),
      ]);
      const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 });
      return new THREE.Line(geo, mat);
    };
    this.gridGroup.add(makeAxis([axisLen, 0.25, 0], '#c94545'));
    this.gridGroup.add(makeAxis([0, axisLen, 0], '#2f8a57'));
    this.gridGroup.add(makeAxis([0, 0.25, axisLen], '#2e6db4'));
  }

  private clearModelGroups(): void {
    for (const part of this.activeParts) {
      disposeRenderPart(part);
    }
    this.activeParts = [];
    this.modelGroup.clear();
    this.edgesGroup.clear();
  }

  private applyRenderOptions(): void {
    this.edgesGroup.visible = this.options.showEdges && !this.options.wireframe;
    this.gridGroup.visible = this.options.showGrid;
    this.materials.setWireframe(this.options.wireframe);
  }

  private computePresetPose(
    preset: CameraPreset,
    outPos: THREE.Vector3,
    outLook: THREE.Vector3,
  ): void {
    const dist = this.modelRadius * 2.95;
    const dockOffsetY = preset === 'top' ? 0 : -11;
    outLook.set(0, this.modelCenterY + dockOffsetY, 0);

    switch (preset) {
      case 'top':
        outPos.set(0, this.modelCenterY + dist * 1.15, 0.01);
        outLook.set(0, this.modelCenterY, 14);
        break;
      case 'front':
        outPos.set(0, this.modelCenterY + dist * 0.08, dist * 1.1);
        break;
      case 'right':
        outPos.set(dist * 1.1, this.modelCenterY + dist * 0.08, 0);
        break;
      case 'iso':
      default:
        outPos.set(dist * 0.84, this.modelCenterY + dist * 0.62, dist * 0.92);
        break;
    }
  }

  private snapToPreset(preset: CameraPreset): void {
    this.computePresetPose(preset, _targetPos, _targetLook);
    this.camera.position.copy(_targetPos);
    this.controls.target.copy(_targetLook);
    this.controls.update();
  }

  private emitSnapshot(): void {
    this.onSnapshot?.({
      ready: !this.disposed,
      softwareRenderer: this.isSoftwareGl,
      partCount: this.partCount,
      triangleCount: this.triangleCount,
      contextLost: this.contextLost,
    });
  }

  private emitCameraDirection(): void {
    const dir = this.getCameraDirection();
    this.cameraListeners.forEach((listener) => listener(dir));
  }

  private applyNavigationMode(): void {
    // V obou režimech: kolečko zoomuje ke kurzoru (THREE v0.187 zoomToCursor),
    // střední tlačítko = PAN, Shift+střední = ORBIT (a levé tlačítko ponechává Orbit na drag pro snadné ovládání i na touchpadu).
    this.controls.zoomToCursor = true;
    this.controls.mouseButtons = {
      LEFT: this.navMode === 'autocad' ? THREE.MOUSE.ROTATE : THREE.MOUSE.ROTATE,
      MIDDLE: this.shiftHeld ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
  }

  private readonly handleKeyChange = (event: KeyboardEvent): void => {
    const nextShift = event.shiftKey;
    if (nextShift !== this.shiftHeld) {
      this.shiftHeld = nextShift;
      this.applyNavigationMode();
    }
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.pointerDownX = event.clientX;
    this.pointerDownY = event.clientY;
    this.shiftHeld = event.shiftKey;
    this.applyNavigationMode();

    // Dvojklik středním tlačítkem = zoom na vše (standard AutoCAD / Fusion)
    if (event.button === 1) {
      const now = performance.now();
      if (now - this.lastMmbDownMs < 350) {
        event.preventDefault();
        this.zoomExtents();
        this.lastMmbDownMs = 0;
        return;
      }
      this.lastMmbDownMs = now;
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    const moveDist = Math.hypot(
      event.clientX - this.pointerDownX,
      event.clientY - this.pointerDownY,
    );
    if (moveDist > 5) {
      return;
    }

    const pick = this.picker.pickAtClientPoint(
      event.clientX,
      event.clientY,
      this.renderer.domElement,
      this.camera,
      this.options.selectionMode,
    );
    this.pickListeners.forEach((listener) => listener(pick));
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    // Aktualizace souřadnic kurzoru na pracovní rovině Y=0 pro stavový řádek
    if (this.coordsListeners.size > 0) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.tmpNdc.set(
          ((event.clientX - rect.left) / rect.width) * 2 - 1,
          -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        this.raycaster.setFromCamera(this.tmpNdc, this.camera);
        if (this.raycaster.ray.intersectPlane(this.groundPlane, this.tmpHit)) {
          const coords: readonly [number, number, number] = [
            this.tmpHit.x,
            this.tmpHit.y,
            this.tmpHit.z,
          ];
          this.coordsListeners.forEach((listener) => listener(coords));
        }
      }
    }

    if (this.isSoftwareGl) {
      return;
    }
    const now = performance.now();
    if (now - this.lastHoverCheck < 50) {
      return;
    }
    this.lastHoverCheck = now;

    const pick = this.picker.pickAtClientPoint(
      event.clientX,
      event.clientY,
      this.renderer.domElement,
      this.camera,
      this.options.selectionMode,
    );

    const nextHoverPart = pick?.partId ?? null;
    const nextHoverFace = pick?.kind === 'face' ? pick.faceId : null;
    const nextHoverEdge = pick?.kind === 'edge' ? pick.edgeId : null;
    if (
      nextHoverPart !== this.highlightState.hoveredPartId ||
      nextHoverFace !== this.highlightState.hoveredFaceId ||
      nextHoverEdge !== this.highlightState.hoveredEdgeId
    ) {
      this.renderer.domElement.style.cursor = pick ? 'pointer' : 'grab';
      this.setHighlight({
        hoveredPartId: nextHoverPart,
        hoveredFaceId: nextHoverFace,
        hoveredEdgeId: nextHoverEdge,
      });
    }
  };

  private readonly handleControlsChange = (): void => {
    this.emitCameraDirection();
    this.requestRender();
  };

  private readonly handleControlsStart = (): void => {
    this.transitionActive = false;
  };

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.emitSnapshot();
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.emitSnapshot();
    this.requestRender();
  };

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = (): void => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private requestRender(): void {
    if (this.disposed || this.contextLost) {
      return;
    }
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;
    this.frameId = window.requestAnimationFrame(() => {
      if (this.disposed) {
        this.renderBusy = false;
        return;
      }
      this.renderDirty = false;

      if (this.transitionActive) {
        const now = performance.now();
        const delta = Math.min(0.05, Math.max(0.001, (now - this.lastTransitionTime) / 1000));
        this.lastTransitionTime = now;
        const lambda = 9;
        this.camera.position.x = THREE.MathUtils.damp(
          this.camera.position.x,
          _targetPos.x,
          lambda,
          delta,
        );
        this.camera.position.y = THREE.MathUtils.damp(
          this.camera.position.y,
          _targetPos.y,
          lambda,
          delta,
        );
        this.camera.position.z = THREE.MathUtils.damp(
          this.camera.position.z,
          _targetPos.z,
          lambda,
          delta,
        );
        this.controls.target.x = THREE.MathUtils.damp(
          this.controls.target.x,
          _targetLook.x,
          lambda,
          delta,
        );
        this.controls.target.y = THREE.MathUtils.damp(
          this.controls.target.y,
          _targetLook.y,
          lambda,
          delta,
        );
        this.controls.target.z = THREE.MathUtils.damp(
          this.controls.target.z,
          _targetLook.z,
          lambda,
          delta,
        );

        if (
          this.camera.position.distanceToSquared(_targetPos) < 0.08 &&
          this.controls.target.distanceToSquared(_targetLook) < 0.08
        ) {
          this.camera.position.copy(_targetPos);
          this.controls.target.copy(_targetLook);
          this.transitionActive = false;
        }
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      const done = (): void => {
        this.renderBusy = false;
        if (this.renderDirty || this.transitionActive) {
          this.requestRender();
        }
      };

      if (this.isSoftwareGl) {
        this.afterDraw(done);
      } else {
        done();
      }
    });
  }
}
