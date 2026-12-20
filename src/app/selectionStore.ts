import type { PickResult } from '../render/types';

export interface SelectionState {
  readonly activePick: PickResult | null;
  readonly selectedFeatureId: string | null;
  readonly selectedComponentId: string | null;
  readonly hiddenPartIds: readonly string[];
  readonly measurePoints: readonly (readonly [number, number, number])[];
}

type Listener = (state: SelectionState) => void;

/**
 * Jediný sdílený store výběru, viditelnosti a bodů měření (Krok 6).
 * Strom prvků, inspektor vlastností i 3D viewport jsou jen zobrazením tohoto store.
 */
export class SelectionStore {
  private state: SelectionState = {
    activePick: null,
    selectedFeatureId: null,
    selectedComponentId: null,
    hiddenPartIds: [],
    measurePoints: [],
  };

  private readonly listeners = new Set<Listener>();

  getState(): SelectionState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  selectFromViewport(pick: PickResult | null): void {
    this.patch({
      activePick: pick,
      selectedFeatureId: pick?.partId ?? null,
    });
  }

  selectFeature(featureId: string | null): void {
    this.patch({
      selectedFeatureId: featureId,
      activePick: featureId
        ? {
            kind: 'face',
            partId: featureId,
            partName: featureId,
            faceId: null,
            edgeId: null,
            worldPoint: [0, 0, 0],
          }
        : null,
    });
  }

  selectComponent(componentId: string | null): void {
    this.patch({ selectedComponentId: componentId });
  }

  toggleVisibility(partId: string): void {
    const isHidden = this.state.hiddenPartIds.includes(partId);
    const hiddenPartIds = isHidden
      ? this.state.hiddenPartIds.filter((id) => id !== partId)
      : [...this.state.hiddenPartIds, partId];
    this.patch({ hiddenPartIds });
  }

  addMeasurePoint(point: readonly [number, number, number]): void {
    const next = [...this.state.measurePoints, point].slice(-2);
    this.patch({ measurePoints: next });
  }

  clearMeasure(): void {
    this.patch({ measurePoints: [] });
  }

  reset(): void {
    this.patch({
      activePick: null,
      selectedFeatureId: null,
      selectedComponentId: null,
      hiddenPartIds: [],
      measurePoints: [],
    });
  }

  private patch(partial: Partial<SelectionState>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((listener) => listener(this.state));
  }
}

export function computeMeasureDistanceMm(
  points: readonly (readonly [number, number, number])[],
): number | null {
  if (points.length < 2) return null;
  const a = points[0];
  const b = points[1];
  if (!a || !b) return null;
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}
