export type CameraPreset = 'iso' | 'top' | 'front' | 'right';
export type SelectionMode = 'auto' | 'face' | 'edge';

export interface RenderOptions {
  readonly showEdges: boolean;
  readonly wireframe: boolean;
  readonly showGrid: boolean;
  readonly selectionMode: SelectionMode;
}

export interface PickResult {
  readonly kind: 'face' | 'edge';
  readonly partId: string;
  readonly partName: string;
  readonly faceId: string | null;
  readonly edgeId: string | null;
  readonly semanticId?: string;
  readonly triangleIndex?: number;
  readonly worldPoint: readonly [number, number, number];
}

export interface HighlightState {
  readonly selectedPartId: string | null;
  readonly selectedFaceId: string | null;
  readonly selectedEdgeId: string | null;
  readonly hoveredPartId: string | null;
  readonly hoveredFaceId: string | null;
  readonly hoveredEdgeId: string | null;
}

export interface ViewportSnapshot {
  readonly ready: boolean;
  readonly softwareRenderer: boolean;
  readonly partCount: number;
  readonly triangleCount: number;
  readonly contextLost: boolean;
}

export interface ToolpathPreviewSegment {
  readonly kind: 'rapid' | 'plunge' | 'cut' | 'retract';
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
}

export interface ScalarFieldOverlayData {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly displacementVectors: Float32Array;
  readonly values: Float32Array;
  readonly minValue: number;
  readonly maxValue: number;
  readonly deformationScale: number;
}
