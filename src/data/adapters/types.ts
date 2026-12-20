/**
 * Společná rozhraní adaptérů import/export formátů v src/data (Krok 10).
 * Vrstva src/data nezná OpenCascade.js ani Three.js; B-Rep serializace pro STEP/IGES
 * může volitelně přijmout delegovaný bridge z aplikační vrstvy.
 */

export interface MeshPartExportData {
  readonly partId: string;
  readonly name: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
}

export interface MeshExportScene {
  readonly name: string;
  readonly parts: readonly MeshPartExportData[];
  readonly edgeSegments?: readonly {
    readonly edgeId: string;
    readonly points: readonly (readonly [number, number, number])[];
  }[];
}

export interface ImportedMeshData {
  readonly formatId: string;
  readonly name: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
}

export type ProjectionPlane = 'top' | 'front' | 'right';

export interface FormatCapabilities {
  readonly formatId: string;
  readonly label: string;
  readonly fileExtension: string;
  readonly mimeType: string;
  readonly supportsExport: boolean;
  readonly supportsImport: boolean;
  readonly note: string;
}

export interface IExchangeFormatAdapter extends FormatCapabilities {
  exportMesh?(scene: MeshExportScene): string | ArrayBuffer;
  importMesh?(content: string | ArrayBuffer, name?: string): ImportedMeshData;
  exportProjection2D?(scene: MeshExportScene, plane: ProjectionPlane): string;
}

export interface BRepExchangeBridge {
  exportStep(): Promise<string>;
  importStep(stepText: string): Promise<MeshExportScene>;
  exportIges(): Promise<string>;
}
