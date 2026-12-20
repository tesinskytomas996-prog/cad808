import type { ResolvedBooleanFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';

export const booleanOperation: IOcctOperation<ResolvedBooleanFeature> = {
  kind: 'boolean',
  execute(feature, { oc, scope, shapes }) {
    const target = shapes.get(feature.targetId);
    const tool = shapes.get(feature.toolId);
    if (!target) {
      throw new Error(`Boolean "${feature.id}": cílové těleso "${feature.targetId}" nebylo nalezeno.`);
    }
    if (!tool) {
      throw new Error(`Boolean "${feature.id}": nástrojové těleso "${feature.toolId}" nebylo nalezeno.`);
    }

    const progress = scope.track(new oc.Message_ProgressRange_1());
    const builder =
      feature.op === 'cut'
        ? scope.track(new oc.BRepAlgoAPI_Cut_3(target, tool, progress))
        : feature.op === 'union'
          ? scope.track(new oc.BRepAlgoAPI_Fuse_3(target, tool, progress))
          : scope.track(new oc.BRepAlgoAPI_Common_3(target, tool, progress));

    if (!builder.IsDone()) {
      throw new Error(`Booleovská operace "${feature.op}" (${feature.id}) v OpenCascade.js selhala.`);
    }

    return scope.track(builder.Shape());
  },
};
