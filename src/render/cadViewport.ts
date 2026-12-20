import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { SceneMeshPacket } from '../kernel/meshTypes';
import { HighlightLayer } from './highlightLayer';
import {
  createMaterialLibrary,
  type GlassFinishSpec,
  type MaterialLibrary,
  type ProfileFinishSpec,
} from './materials';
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
  private readonly measurementGroup = new THREE.Group();
  private readonly dimensionGroup = new THREE.Group();
  private readonly contactShadow: THREE.Mesh;
  private readonly contactShadowTexture: THREE.CanvasTexture;
  private floorMesh: THREE.Mesh | null = null;
  private majorGrid: THREE.GridHelper | null = null;
  private minorGrid: THREE.GridHelper | null = null;
  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private interiorLight!: THREE.PointLight;
  private currentTheme: 'light' | 'dark' = 'light';
  private lightingMood: 'studio' | 'day' | 'night' = 'studio';
  private envMode: 'studio' | 'house' = 'studio';
  private readonly houseEnvGroup = new THREE.Group();
  private skyDome: THREE.Mesh | null = null;
  private skyCanvas: HTMLCanvasElement | null = null;
  private skyTexture: THREE.CanvasTexture | null = null;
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
  private layerVisibility = {
    glass: true,
    handles: true,
    gaskets: true,
  };
  private showDimensions = true;
  private lastBounds: { min: readonly [number, number, number]; max: readonly [number, number, number] } | null = null;
  private sectionAxis: 'off' | 'x' | 'y' | 'z' = 'off';
  private sectionRatio = 0.5;
  private sectionHelper: THREE.Mesh | null = null;
  private sashAction: 'closed' | 'open' | 'tilt' | 'micro' | 'slide' = 'closed';
  private sashTargetAmount = 0;
  private sashCurrentAmount = 0;
  private sashAnimActive = false;
  private lastSashAnimTime = 0;
  private sashGroups: Array<{
    readonly prefix: 'sash-left-' | 'sash-right-' | 'sash-front-' | 'sash-';
    readonly parts: BuiltRenderPart[];
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly centerZ: number;
    readonly width: number;
  }> = [];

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
    this.renderer.localClippingEnabled = true;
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

    this.setupHouseEnvironment();
    this.houseEnvGroup.visible = false;
    this.scene.add(this.houseEnvGroup);
    if (this.skyDome) {
      this.skyDome.visible = false;
      this.scene.add(this.skyDome);
    }

    this.scene.add(this.gridGroup);
    this.scene.add(this.modelGroup);
    this.scene.add(this.edgesGroup);
    this.scene.add(this.toolpathGroup);
    this.scene.add(this.scalarFieldGroup);
    this.scene.add(this.measurementGroup);
    this.scene.add(this.dimensionGroup);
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
    this.currentTheme = theme;
    this.applyLightingMood();
  }

  setLightingMood(mood: 'studio' | 'day' | 'night'): void {
    this.lightingMood = mood;
    this.applyLightingMood();
  }

  setEnvironmentMode(mode: 'studio' | 'house'): void {
    if (this.envMode === mode) return;
    this.envMode = mode;
    const isHouse = mode === 'house';
    this.houseEnvGroup.visible = isHouse;
    if (this.skyDome) {
      this.skyDome.visible = isHouse;
    }
    this.rebuildHouseEnvironment();
    this.applyLightingMood();
  }

  setViewSide(side: 'interior' | 'exterior' | 'iso'): void {
    if (side === 'iso') {
      this.setCameraPreset('iso');
      return;
    }
    const dist = Math.max(this.modelRadius * 2.95, 70);
    _targetLook.set(0, this.modelCenterY, 0);
    if (side === 'interior') {
      _targetPos.set(0, this.modelCenterY + dist * 0.06, dist * 1.12);
    } else {
      _targetPos.set(0, this.modelCenterY + dist * 0.08, -dist * 1.12);
    }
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

  private applyLightingMood(): void {
    const isDarkTheme = this.currentTheme === 'dark';
    const isNight = this.lightingMood === 'night';
    const isDay = this.lightingMood === 'day';

    let bg = isDarkTheme ? '#161b22' : '#dfe6ed';
    let floorColor = isDarkTheme ? '#1b222c' : '#d8e1e9';
    let exposure = isDarkTheme ? 1.18 : 1.08;
    let useDarkGrid = isDarkTheme;

    if (isDay) {
      bg = '#cfe5fa';
      floorColor = '#d2d8dc';
      exposure = 1.24;
      useDarkGrid = false;
      this.hemiLight.color.set('#e8f4ff');
      this.hemiLight.groundColor.set('#9ab0c4');
      this.hemiLight.intensity = 1.25;
      this.keyLight.color.set('#fff6dc');
      this.keyLight.intensity = 2.85;
      this.keyLight.position.set(170, 250, -180);
      this.rimLight.color.set('#b7d5f6');
      this.rimLight.intensity = 0.85;
      this.rimLight.position.set(-140, 120, 170);
      this.interiorLight.intensity = 0;
    } else if (isNight) {
      bg = '#0f172a';
      floorColor = '#111827';
      exposure = 1.02;
      useDarkGrid = true;
      this.hemiLight.color.set('#334d7a');
      this.hemiLight.groundColor.set('#0b101b');
      this.hemiLight.intensity = 0.55;
      this.keyLight.color.set('#9ec5fe');
      this.keyLight.intensity = 1.05;
      this.keyLight.position.set(-160, 210, -165);
      this.rimLight.color.set('#4c6b9c');
      this.rimLight.intensity = 0.45;
      this.rimLight.position.set(150, 90, -140);
      this.interiorLight.color.set('#ffb86c');
      this.interiorLight.intensity = 4.2;
      this.interiorLight.position.set(0, Math.max(900, this.modelCenterY + 120), 920);
    } else {
      this.hemiLight.color.set('#d6e5f5');
      this.hemiLight.groundColor.set('#8f9aa6');
      this.hemiLight.intensity = 0.95;
      this.keyLight.color.set('#fff2df');
      this.keyLight.intensity = 2.15;
      this.keyLight.position.set(160, 220, 145);
      this.rimLight.color.set('#c8ddf7');
      this.rimLight.intensity = 0.95;
      this.rimLight.position.set(-150, 95, -160);
      this.interiorLight.intensity = 0;
    }

    this.scene.background = new THREE.Color(bg);
    this.scene.fog = new THREE.Fog(bg, 380, 960);
    this.renderer.toneMappingExposure = exposure;

    if (this.floorMesh) {
      const mat = this.floorMesh.material as THREE.MeshStandardMaterial;
      mat.color.set(floorColor);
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
      useDarkGrid ? '#3a4658' : '#98a8b8',
      useDarkGrid ? '#27303e' : '#becad5',
    );
    rebuildGridColor(
      this.minorGrid,
      useDarkGrid ? '#242c39' : '#cad4de',
      useDarkGrid ? '#1f2631' : '#d0d9e2',
    );

    this.updateSkyDomeTexture();
    if (this.envMode === 'house' && this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = 2600;
      this.scene.fog.far = 9200;
    }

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
    this.lastBounds = { min: packet.bounds.min, max: packet.bounds.max };

    this.applyRenderOptions();
    this.buildSashKinematicsGroups();
    this.applySashKinematicsTransform();
    this.rebuildHouseEnvironment();
    this.rebuildDimensionOverlay();
    this.applySectionCut();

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

  setLayerVisibility(next: Partial<{ readonly glass: boolean; readonly handles: boolean; readonly gaskets: boolean }>): void {
    this.layerVisibility = { ...this.layerVisibility, ...next };
    this.applyLayerVisibility();
    this.requestRender();
  }

  setProfileFinish(finish: ProfileFinishSpec): void {
    this.materials.setProfileFinish(finish);
    this.requestRender();
  }

  setInteriorFinish(finish: ProfileFinishSpec): void {
    this.materials.setInteriorFinish(finish);
    this.requestRender();
  }

  setGlassFinish(finish: GlassFinishSpec): void {
    this.materials.setGlassFinish(finish);
    this.requestRender();
  }

  setShowDimensions(enabled: boolean): void {
    this.showDimensions = enabled;
    this.rebuildDimensionOverlay();
    this.requestRender();
  }

  setSectionCut(axis: 'off' | 'x' | 'y' | 'z', ratio = 0.5): void {
    this.sectionAxis = axis;
    this.sectionRatio = THREE.MathUtils.clamp(ratio, 0.05, 0.95);
    this.applySectionCut();
    this.requestRender();
  }

  setSashKinematics(action: 'closed' | 'open' | 'tilt' | 'micro' | 'slide'): void {
    const modeChanged = this.sashAction !== action;
    this.sashAction = action;
    this.sashTargetAmount = action === 'closed' ? 0 : 1;
    if (modeChanged && action !== 'closed') {
      this.sashCurrentAmount = 0;
    }
    if (this.isSoftwareGl) {
      this.sashCurrentAmount = this.sashTargetAmount;
      this.sashAnimActive = false;
      this.applySashKinematicsTransform();
      this.requestRender();
      return;
    }
    this.sashAnimActive = true;
    this.lastSashAnimTime = performance.now();
    this.requestRender();
  }

  setMeasurementLine(
    pointA: readonly [number, number, number] | null,
    pointB: readonly [number, number, number] | null,
  ): void {
    this.clearMeasurementLine();
    if (!pointA) {
      this.requestRender();
      return;
    }

    const markerRadius = Math.max(8, Math.min(24, this.modelRadius * 0.018));
    const sphereGeo = new THREE.SphereGeometry(markerRadius, 14, 14);
    const matA = new THREE.MeshBasicMaterial({ color: 0x06b6d4, depthTest: false });
    const markerA = new THREE.Mesh(sphereGeo, matA);
    markerA.position.set(pointA[0], pointA[1], pointA[2]);
    markerA.renderOrder = 10;
    this.measurementGroup.add(markerA);

    if (pointB) {
      const matB = new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false });
      const markerB = new THREE.Mesh(sphereGeo.clone(), matB);
      markerB.position.set(pointB[0], pointB[1], pointB[2]);
      markerB.renderOrder = 10;
      this.measurementGroup.add(markerB);

      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(pointA[0], pointA[1], pointA[2]),
        new THREE.Vector3(pointB[0], pointB[1], pointB[2]),
      ]);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, depthTest: false, transparent: true, opacity: 0.95 });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 9;
      this.measurementGroup.add(line);
    }

    this.requestRender();
  }

  clearMeasurementLine(): void {
    this.measurementGroup.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    });
    this.measurementGroup.clear();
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
    this.clearMeasurementLine();
    this.clearDimensionOverlay();
    this.clearSectionHelper();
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
    this.clearHouseEnvironment();
    if (this.skyDome) {
      this.skyDome.geometry.dispose();
      (this.skyDome.material as THREE.Material).dispose();
      this.skyDome = null;
    }
    this.skyTexture?.dispose();
    this.skyTexture = null;
    this.skyCanvas = null;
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
    this.hemiLight = new THREE.HemisphereLight('#d6e5f5', '#8f9aa6', 0.95);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight('#fff2df', 2.15);
    this.keyLight.position.set(160, 220, 145);
    if (!this.isSoftwareGl) {
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(1024, 1024);
      this.keyLight.shadow.camera.left = -150;
      this.keyLight.shadow.camera.right = 150;
      this.keyLight.shadow.camera.top = 150;
      this.keyLight.shadow.camera.bottom = -150;
      this.keyLight.shadow.camera.near = 40;
      this.keyLight.shadow.camera.far = 520;
      this.keyLight.shadow.bias = -0.0005;
      this.keyLight.shadow.normalBias = 0.04;
    }
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight('#c8ddf7', 0.95);
    this.rimLight.position.set(-150, 95, -160);
    this.scene.add(this.rimLight);

    this.interiorLight = new THREE.PointLight('#ffb86c', 0, 4200, 1.2);
    this.interiorLight.position.set(0, 1100, 920);
    this.scene.add(this.interiorLight);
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

  private setupHouseEnvironment(): void {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    this.skyCanvas = canvas;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.skyTexture = texture;

    const skyGeo = new THREE.SphereGeometry(5600, 32, 20);
    const skyMat = new THREE.MeshBasicMaterial({
      map: texture,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.updateSkyDomeTexture();
    this.rebuildHouseEnvironment();
  }

  private updateSkyDomeTexture(): void {
    if (!this.skyCanvas || !this.skyTexture) return;
    const ctx = this.skyCanvas.getContext('2d');
    if (!ctx) return;
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    if (this.lightingMood === 'night') {
      grad.addColorStop(0.0, '#050b18');
      grad.addColorStop(0.45, '#0f1f3d');
      grad.addColorStop(0.55, '#1b2c4b');
      grad.addColorStop(1.0, '#090d16');
    } else if (this.lightingMood === 'day') {
      grad.addColorStop(0.0, '#2f72c4');
      grad.addColorStop(0.38, '#7ab8f0');
      grad.addColorStop(0.52, '#dceeff');
      grad.addColorStop(0.58, '#c8d8e6');
      grad.addColorStop(1.0, '#a3b1bd');
    } else {
      grad.addColorStop(0.0, '#89a3be');
      grad.addColorStop(0.45, '#cbd8e6');
      grad.addColorStop(0.55, '#e8eef5');
      grad.addColorStop(1.0, '#c2ccd6');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    this.skyTexture.needsUpdate = true;
  }

  private clearHouseEnvironment(): void {
    const disposed = new Set<THREE.BufferGeometry | THREE.Material>();
    this.houseEnvGroup.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        if (!disposed.has(child.geometry)) {
          child.geometry.dispose();
          disposed.add(child.geometry);
        }
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) {
          if (!disposed.has(m)) {
            m.dispose();
            disposed.add(m);
          }
        }
      }
    });
    this.houseEnvGroup.clear();
  }

  private rebuildHouseEnvironment(): void {
    this.clearHouseEnvironment();
    if (this.envMode !== 'house') return;

    // Přesný otvor kolem rámu okna/dveří (výchozí 1200x1500, pokud ještě nebyl načten model)
    let minX = -600;
    let maxX = 600;
    let minY = 0;
    let maxY = 1500;
    let minZ = -35;
    let maxZ = 35;

    const frameParts = this.activeParts.filter(
      (p) =>
        p.partId === 'frame-bottom' ||
        p.partId === 'frame-top' ||
        p.partId === 'frame-left' ||
        p.partId === 'frame-right',
    );
    if (frameParts.length > 0) {
      const fBox = new THREE.Box3();
      for (const fp of frameParts) {
        if (!fp.geometry.boundingBox) fp.geometry.computeBoundingBox();
        if (fp.geometry.boundingBox) fBox.union(fp.geometry.boundingBox);
      }
      if (!fBox.isEmpty()) {
        minX = fBox.min.x;
        maxX = fBox.max.x;
        minY = fBox.min.y;
        maxY = fBox.max.y;
        minZ = fBox.min.z;
        maxZ = fBox.max.z;
      }
    } else if (this.lastBounds) {
      [minX, minY, minZ] = this.lastBounds.min;
      [maxX, maxY, maxZ] = this.lastBounds.max;
    }

    const wallDepth = 360;
    const wingW = 1900;
    const wallTopY = Math.max(maxY + 950, 2900);
    const groundY = Math.min(0, minY - 40);
    const wallCenterZ = (minZ + maxZ) * 0.5 - wallDepth * 0.5 + 32;
    const openingW = Math.max(300, maxX - minX);
    const isNight = this.lightingMood === 'night';

    const plasterMat = new THREE.MeshStandardMaterial({
      color: isNight ? '#908d87' : '#ebe5da',
      roughness: 0.92,
      metalness: 0.0,
    });
    const plinthMat = new THREE.MeshStandardMaterial({
      color: isNight ? '#44484f' : '#7b8088',
      roughness: 0.9,
      metalness: 0.05,
    });
    const terraceMat = new THREE.MeshStandardMaterial({
      color: isNight ? '#4e4135' : '#9c7d5c',
      roughness: 0.82,
      metalness: 0.02,
    });
    const grassMat = new THREE.MeshStandardMaterial({
      color: isNight ? '#1f2e1f' : '#6f8c5a',
      roughness: 0.98,
      metalness: 0.0,
    });

    const addBox = (
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: THREE.Material,
    ) => {
      if (w <= 1 || h <= 1 || d <= 1) return;
      const geo = new THREE.BoxGeometry(w, h, d);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.receiveShadow = !this.isSoftwareGl;
      mesh.castShadow = !this.isSoftwareGl;
      this.houseEnvGroup.add(mesh);
    };

    // Levá a pravá omítnutá stěna fasády
    addBox(wingW, wallTopY - groundY, wallDepth, minX - wingW * 0.5, (wallTopY + groundY) * 0.5, wallCenterZ, plasterMat);
    addBox(wingW, wallTopY - groundY, wallDepth, maxX + wingW * 0.5, (wallTopY + groundY) * 0.5, wallCenterZ, plasterMat);
    // Nadpraží nad otvorem
    const lintelH = wallTopY - maxY;
    addBox(openingW, lintelH, wallDepth, (minX + maxX) * 0.5, maxY + lintelH * 0.5, wallCenterZ, plasterMat);
    // Parapetní zeď pod oknem (jen když rám nezačíná na podlaze)
    if (minY - groundY > 40) {
      const sillWallH = minY - groundY;
      addBox(openingW, sillWallH, wallDepth, (minX + maxX) * 0.5, groundY + sillWallH * 0.5, wallCenterZ, plasterMat);
    }

    // Sokl domu podél celé fasády (exteriér)
    const facadeW = wingW * 2 + openingW;
    addBox(facadeW + 40, 260, 26, (minX + maxX) * 0.5, groundY + 130, wallCenterZ - wallDepth * 0.5 - 12, plinthMat);
    // Jemná střešní římsa
    addBox(facadeW + 120, 95, wallDepth + 160, (minX + maxX) * 0.5, wallTopY + 47, wallCenterZ - 40, plinthMat);

    // Dřevěná terasa v exteriéru + travnatý pás
    addBox(facadeW + 800, 36, 2200, (minX + maxX) * 0.5, groundY - 18, wallCenterZ - wallDepth * 0.5 - 1100, terraceMat);
    // Interiérová dubová podlaha
    addBox(facadeW + 400, 32, 1800, (minX + maxX) * 0.5, groundY - 16, wallCenterZ + wallDepth * 0.5 + 900, terraceMat);
    // Zahrada / okolní rovina
    const lawnGeo = new THREE.PlaneGeometry(14000, 14000);
    lawnGeo.rotateX(-Math.PI / 2);
    const lawn = new THREE.Mesh(lawnGeo, grassMat);
    lawn.position.set((minX + maxX) * 0.5, groundY - 40, wallCenterZ);
    lawn.receiveShadow = !this.isSoftwareGl;
    this.houseEnvGroup.add(lawn);
  }

  private clearModelGroups(): void {
    for (const part of this.activeParts) {
      disposeRenderPart(part);
    }
    this.activeParts = [];
    this.sashGroups = [];
    this.modelGroup.clear();
    this.edgesGroup.clear();
  }

  private buildSashKinematicsGroups(): void {
    const buckets: Record<'sash-left-' | 'sash-right-' | 'sash-front-' | 'sash-', BuiltRenderPart[]> = {
      'sash-left-': [],
      'sash-right-': [],
      'sash-front-': [],
      'sash-': [],
    };
    for (const part of this.activeParts) {
      if (part.partId.startsWith('sash-left-')) {
        buckets['sash-left-'].push(part);
      } else if (part.partId.startsWith('sash-right-')) {
        buckets['sash-right-'].push(part);
      } else if (part.partId.startsWith('sash-front-')) {
        buckets['sash-front-'].push(part);
      } else if (part.partId.startsWith('sash-') && !part.partId.startsWith('sash-back-')) {
        buckets['sash-'].push(part);
      }
    }

    const tmpBox = new THREE.Box3();
    this.sashGroups = (Object.keys(buckets) as Array<keyof typeof buckets>)
      .map((prefix) => {
        const parts = buckets[prefix];
        if (parts.length === 0) return null;
        tmpBox.makeEmpty();
        for (const p of parts) {
          if (p.partId.includes('-handle-')) continue;
          if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
          if (p.geometry.boundingBox) {
            tmpBox.union(p.geometry.boundingBox);
          }
        }
        if (tmpBox.isEmpty()) return null;
        return {
          prefix,
          parts,
          minX: tmpBox.min.x,
          maxX: tmpBox.max.x,
          minY: tmpBox.min.y,
          centerZ: (tmpBox.min.z + tmpBox.max.z) * 0.5,
          width: Math.max(200, tmpBox.max.x - tmpBox.min.x),
        };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
  }

  private applySashKinematicsTransform(): void {
    const t = this.sashCurrentAmount;
    const mat = new THREE.Matrix4();
    const tToPivot = new THREE.Matrix4();
    const rot = new THREE.Matrix4();
    const tBack = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();

    for (const group of this.sashGroups) {
      mat.identity();
      if (t > 0.0005 && this.sashAction !== 'closed') {
        if (this.sashAction === 'slide') {
          if (group.prefix === 'sash-front-' || group.prefix === 'sash-') {
            mat.makeTranslation(-group.width * 0.62 * t, 0, 0);
          }
        } else if (this.sashAction === 'open') {
          const isLeftLeaf = group.prefix === 'sash-left-';
          const hingeX = isLeftLeaf ? group.minX : group.maxX;
          const angleRad = (isLeftLeaf ? -1 : 1) * THREE.MathUtils.degToRad(42) * t;
          tToPivot.makeTranslation(-hingeX, 0, -group.centerZ);
          rot.makeRotationY(angleRad);
          tBack.makeTranslation(hingeX, 0, group.centerZ);
          mat.multiplyMatrices(tBack, rot).multiply(tToPivot);
        } else if (this.sashAction === 'tilt' || this.sashAction === 'micro') {
          const maxDeg = this.sashAction === 'micro' ? 3.5 : 12.5;
          const angleRad = THREE.MathUtils.degToRad(maxDeg) * t;
          tToPivot.makeTranslation(0, -group.minY, -group.centerZ);
          rot.makeRotationX(angleRad);
          tBack.makeTranslation(0, group.minY, group.centerZ);
          mat.multiplyMatrices(tBack, rot).multiply(tToPivot);
        }
      }
      mat.decompose(pos, quat, scale);
      for (const part of group.parts) {
        part.mesh.position.copy(pos);
        part.mesh.quaternion.copy(quat);
        part.mesh.scale.copy(scale);
        part.edgeLines.position.copy(pos);
        part.edgeLines.quaternion.copy(quat);
        part.edgeLines.scale.copy(scale);
      }
    }
  }

  private applyRenderOptions(): void {
    this.edgesGroup.visible = this.options.showEdges && !this.options.wireframe;
    this.gridGroup.visible = this.options.showGrid;
    this.materials.setWireframe(this.options.wireframe);
    this.applyLayerVisibility();
  }

  private applyLayerVisibility(): void {
    for (const part of this.activeParts) {
      let visible = true;
      if (part.materialKey === 'glass-clear') {
        visible = this.layerVisibility.glass;
      } else if (part.materialKey === 'handle-steel') {
        visible = this.layerVisibility.handles;
      } else if (part.materialKey === 'gasket-epdm') {
        visible = this.layerVisibility.gaskets;
      }
      part.mesh.visible = visible;
      part.edgeLines.visible = visible;
    }
  }

  private clearSectionHelper(): void {
    if (this.sectionHelper) {
      this.scene.remove(this.sectionHelper);
      this.sectionHelper.geometry.dispose();
      (this.sectionHelper.material as THREE.Material).dispose();
      this.sectionHelper = null;
    }
  }

  private applySectionCut(): void {
    this.clearSectionHelper();
    if (this.sectionAxis === 'off' || !this.lastBounds) {
      this.materials.setClippingPlanes([]);
      return;
    }

    const [minX, minY, minZ] = this.lastBounds.min;
    const [maxX, maxY, maxZ] = this.lastBounds.max;
    const sx = Math.max(200, maxX - minX);
    const sy = Math.max(200, maxY - minY);
    const sz = Math.max(200, maxZ - minZ);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    let plane: THREE.Plane;
    let helperGeo: THREE.PlaneGeometry;
    const helperPos = new THREE.Vector3(cx, cy, cz);
    const helperRot = new THREE.Euler();

    if (this.sectionAxis === 'x') {
      const cutX = minX + (maxX - minX) * this.sectionRatio;
      plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), cutX);
      helperGeo = new THREE.PlaneGeometry(sz * 1.45, sy * 1.2);
      helperPos.set(cutX, cy, cz);
      helperRot.set(0, Math.PI / 2, 0);
    } else if (this.sectionAxis === 'y') {
      const cutY = minY + (maxY - minY) * this.sectionRatio;
      plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), cutY);
      helperGeo = new THREE.PlaneGeometry(sx * 1.2, sz * 1.45);
      helperPos.set(cx, cutY, cz);
      helperRot.set(-Math.PI / 2, 0, 0);
    } else {
      const cutZ = minZ + (maxZ - minZ) * this.sectionRatio;
      plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), cutZ);
      helperGeo = new THREE.PlaneGeometry(sx * 1.2, sy * 1.2);
      helperPos.set(cx, cy, cutZ);
    }

    this.materials.setClippingPlanes([plane]);

    const helperMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const helper = new THREE.Mesh(helperGeo, helperMat);
    helper.position.copy(helperPos);
    helper.rotation.copy(helperRot);
    helper.renderOrder = 5;
    this.sectionHelper = helper;
    this.scene.add(helper);
  }

  private clearDimensionOverlay(): void {
    this.dimensionGroup.traverse((child) => {
      if (child instanceof THREE.Line) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      } else if (child instanceof THREE.Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    });
    this.dimensionGroup.clear();
  }

  private makeDimensionSprite(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.beginPath();
      ctx.roundRect(8, 8, 240, 48, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 26px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, 34);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
    const sprite = new THREE.Sprite(mat);
    const scaleW = Math.max(220, this.modelRadius * 0.34);
    sprite.scale.set(scaleW, scaleW * 0.25, 1);
    sprite.renderOrder = 12;
    return sprite;
  }

  private rebuildDimensionOverlay(): void {
    this.clearDimensionOverlay();
    if (!this.showDimensions || !this.lastBounds) {
      return;
    }

    let [minX, minY, minZ] = this.lastBounds.min;
    let [maxX, maxY, maxZ] = this.lastBounds.max;

    // Pokud existuje rám, měříme přesné rozměry okna (nikoliv zdiva či žaluzie)
    const frameParts = this.activeParts.filter(
      (p) =>
        p.partId === 'frame-bottom' ||
        p.partId === 'frame-top' ||
        p.partId === 'frame-left' ||
        p.partId === 'frame-right',
    );
    if (frameParts.length > 0) {
      const fBox = new THREE.Box3();
      for (const fp of frameParts) {
        if (!fp.geometry.boundingBox) fp.geometry.computeBoundingBox();
        if (fp.geometry.boundingBox) fBox.union(fp.geometry.boundingBox);
      }
      if (!fBox.isEmpty()) {
        minX = fBox.min.x;
        minY = fBox.min.y;
        minZ = fBox.min.z;
        maxX = fBox.max.x;
        maxY = fBox.max.y;
        maxZ = fBox.max.z;
      }
    }

    const widthMm = Math.round(maxX - minX);
    const heightMm = Math.round(maxY - minY);
    const depthMm = Math.round(maxZ - minZ);
    const offset = Math.max(120, this.modelRadius * 0.14);
    const tick = Math.max(26, offset * 0.18);
    const zRef = maxZ + offset * 0.22;

    const lineMat = new THREE.LineBasicMaterial({
      color: 0x0284c7,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const addLine = (a: [number, number, number], b: [number, number, number]) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...a),
        new THREE.Vector3(...b),
      ]);
      const line = new THREE.Line(geo, lineMat);
      line.renderOrder = 11;
      this.dimensionGroup.add(line);
    };

    // Šířková kóta (nahoře nad sestavou)
    const dimY = maxY + offset;
    addLine([minX, maxY + 18, zRef], [minX, dimY + tick, zRef]);
    addLine([maxX, maxY + 18, zRef], [maxX, dimY + tick, zRef]);
    addLine([minX, dimY, zRef], [maxX, dimY, zRef]);
    const wSprite = this.makeDimensionSprite(`Š ${widthMm} mm`);
    wSprite.position.set((minX + maxX) * 0.5, dimY + tick * 1.4, zRef);
    this.dimensionGroup.add(wSprite);

    // Výšková kóta (vpravo vedle sestavy)
    const dimX = maxX + offset;
    addLine([maxX + 18, minY, zRef], [dimX + tick, minY, zRef]);
    addLine([maxX + 18, maxY, zRef], [dimX + tick, maxY, zRef]);
    addLine([dimX, minY, zRef], [dimX, maxY, zRef]);
    const hSprite = this.makeDimensionSprite(`V ${heightMm} mm`);
    hSprite.position.set(dimX + tick * 2.2, (minY + maxY) * 0.5, zRef);
    this.dimensionGroup.add(hSprite);

    // Hloubková kóta (dole na boku)
    const dimBX = minX - offset * 0.85;
    addLine([dimBX, minY + 10, minZ], [dimBX, minY + 10, maxZ]);
    addLine([minX - 18, minY + 10, minZ], [dimBX - tick * 0.6, minY + 10, minZ]);
    addLine([minX - 18, minY + 10, maxZ], [dimBX - tick * 0.6, minY + 10, maxZ]);
    const dSprite = this.makeDimensionSprite(`H ${depthMm} mm`);
    dSprite.position.set(dimBX - tick * 1.6, minY + 10, (minZ + maxZ) * 0.5);
    this.dimensionGroup.add(dSprite);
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

      if (this.sashAnimActive) {
        const now = performance.now();
        const delta = Math.min(0.05, Math.max(0.001, (now - this.lastSashAnimTime) / 1000));
        this.lastSashAnimTime = now;
        this.sashCurrentAmount = THREE.MathUtils.damp(
          this.sashCurrentAmount,
          this.sashTargetAmount,
          7.5,
          delta,
        );
        if (Math.abs(this.sashCurrentAmount - this.sashTargetAmount) < 0.002) {
          this.sashCurrentAmount = this.sashTargetAmount;
          this.sashAnimActive = false;
        }
        this.applySashKinematicsTransform();
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      const done = (): void => {
        this.renderBusy = false;
        if (this.renderDirty || this.transitionActive || this.sashAnimActive) {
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
