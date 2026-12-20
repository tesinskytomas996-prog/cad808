import type { OpenCascadeInstance, TopoDS_Shape } from 'opencascade.js';
import type { ResolvedCadFeature } from '../../../data/schema';
import type { OcctScope } from './occtScope';

export interface OcctBuildContext {
  readonly oc: OpenCascadeInstance;
  readonly scope: OcctScope;
  readonly shapes: ReadonlyMap<string, TopoDS_Shape>;
}

export type OperationKind = ResolvedCadFeature['kind'];

export type FeatureByKind<K extends OperationKind> = Extract<
  ResolvedCadFeature,
  { readonly kind: K }
>;

export type OperationMap = {
  [K in OperationKind]?: IOcctOperation<FeatureByKind<K>>;
};

export type ConcreteOcctOperation = {
  [K in OperationKind]: IOcctOperation<FeatureByKind<K>>;
}[OperationKind];

/**
 * Jednotné rozhraní pro každou CAD operaci v registru OpenCascade.js kernelu.
 */
export interface IOcctOperation<TFeature extends ResolvedCadFeature = ResolvedCadFeature> {
  readonly kind: TFeature['kind'];
  execute(feature: TFeature, context: OcctBuildContext): TopoDS_Shape;
}

export class OcctOperationRegistry {
  private readonly handlers: OperationMap = {};

  register(operation: ConcreteOcctOperation): this {
    switch (operation.kind) {
      case 'box':
        this.handlers.box = operation;
        break;
      case 'cylinder':
        this.handlers.cylinder = operation;
        break;
      case 'sphere':
        this.handlers.sphere = operation;
        break;
      case 'extrude':
        this.handlers.extrude = operation;
        break;
      case 'revolve':
        this.handlers.revolve = operation;
        break;
      case 'fillet':
        this.handlers.fillet = operation;
        break;
      case 'chamfer':
        this.handlers.chamfer = operation;
        break;
      case 'shell':
        this.handlers.shell = operation;
        break;
      case 'boolean':
        this.handlers.boolean = operation;
        break;
    }
    return this;
  }

  execute(feature: ResolvedCadFeature, context: OcctBuildContext): TopoDS_Shape {
    switch (feature.kind) {
      case 'box': {
        const handler = this.handlers.box;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'cylinder': {
        const handler = this.handlers.cylinder;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'sphere': {
        const handler = this.handlers.sphere;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'extrude': {
        const handler = this.handlers.extrude;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'revolve': {
        const handler = this.handlers.revolve;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'fillet': {
        const handler = this.handlers.fillet;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'chamfer': {
        const handler = this.handlers.chamfer;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'shell': {
        const handler = this.handlers.shell;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
      case 'boolean': {
        const handler = this.handlers.boolean;
        if (!handler) {
          throw new Error(`Operace "${feature.kind}" není v registru OCCT kernelu registrována.`);
        }
        return handler.execute(feature, context);
      }
    }
  }
}
