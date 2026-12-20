import { moveFeature, toggleFeatureEnabled } from '../data/featureHistory';
import type { CadDocument } from '../data/schema';
import type { ICommand } from './commands';

export class ReplaceDocumentCommand implements ICommand<CadDocument> {
  readonly label: string;
  private readonly previousDoc: CadDocument;
  private readonly nextDoc: CadDocument;

  constructor(previousDoc: CadDocument, nextDoc: CadDocument, label: string) {
    this.previousDoc = previousDoc;
    this.nextDoc = nextDoc;
    this.label = label;
  }

  execute(_current: CadDocument): CadDocument {
    return this.nextDoc;
  }

  undo(_current: CadDocument): CadDocument {
    return this.previousDoc;
  }
}

export class ToggleFeatureCommand implements ICommand<CadDocument> {
  readonly label: string;
  private readonly featureId: string;
  private readonly previousEnabled: boolean;
  private readonly nextEnabled: boolean;

  constructor(
    featureId: string,
    featureName: string,
    previousEnabled: boolean,
    nextEnabled: boolean,
  ) {
    this.featureId = featureId;
    this.previousEnabled = previousEnabled;
    this.nextEnabled = nextEnabled;
    this.label = `${nextEnabled ? 'Zapnout' : 'Vypnout'}: ${featureName}`;
  }

  execute(current: CadDocument): CadDocument {
    return toggleFeatureEnabled(current, this.featureId, this.nextEnabled);
  }

  undo(current: CadDocument): CadDocument {
    return toggleFeatureEnabled(current, this.featureId, this.previousEnabled);
  }
}

export class ReorderFeatureCommand implements ICommand<CadDocument> {
  readonly label: string;
  private readonly featureId: string;
  private readonly direction: 'up' | 'down';

  constructor(featureId: string, featureName: string, direction: 'up' | 'down') {
    this.featureId = featureId;
    this.direction = direction;
    this.label = `Posunout ${direction === 'up' ? 'výš' : 'níž'}: ${featureName}`;
  }

  execute(current: CadDocument): CadDocument {
    return moveFeature(current, this.featureId, this.direction) ?? current;
  }

  undo(current: CadDocument): CadDocument {
    const reverse = this.direction === 'up' ? 'down' : 'up';
    return moveFeature(current, this.featureId, reverse) ?? current;
  }
}
