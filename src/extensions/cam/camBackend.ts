import type {
  CamToolpathRequest,
  CamToolpathResult,
  CamToolpathSegment,
  ICamPostProcessorPlugin,
} from '../contracts';
import {
  MACHINE_PROFILE_TEMPLATES,
  postProcessToGcode,
  type MachineProfile,
} from './gcodePostProcessor';
import {
  generateContourToolpath,
  type UserCuttingParams,
} from './toolpath2d';

/**
 * Implementace `ICamPostProcessorPlugin` (Krok 12 — src/extensions/cam).
 * POZOR: Výstupní G-kód vždy vychází ze zadaných uživatelských parametrů
 * a vyžaduje ruční kontrolu i ověření na stroji.
 */
export interface ExtendedCamRequest extends CamToolpathRequest {
  readonly userCuttingParams: UserCuttingParams;
  readonly machineProfile?: MachineProfile;
  readonly contour?: readonly (readonly [number, number])[];
}

export const coreCam2DPlugin: ICamPostProcessorPlugin = {
  id: 'core-cam-2d',
  name: 'CAM 2D (cutting list, kontura, kapsa, vrtání, G-kód)',
  version: '1.0.0',
  kind: 'cam',
  implemented: true,
  async generateToolpath(request: CamToolpathRequest): Promise<CamToolpathResult> {
    const ext = request as Partial<ExtendedCamRequest>;
    if (!ext.userCuttingParams) {
      throw new Error(
        'CAM vyžaduje explicitní uživatelské řezné parametry (userCuttingParams). Žádné neověřené předvolby nejsou použity automaticky.',
      );
    }
    const contour = ext.contour;
    if (!contour || contour.length < 3) {
      throw new Error('CAM plugin vyžaduje uzavřenou 2D konturu (minimálně 3 body).');
    }

    const plan = generateContourToolpath({
      name: `Kontura ${request.documentId}`,
      contour,
      compensation: 'outside',
      params: {
        ...ext.userCuttingParams,
        toolDiameterMm: request.toolDiameterMm,
        spindleRpm: request.spindleRpm ?? ext.userCuttingParams.spindleRpm,
      },
    });
    const machine = ext.machineProfile ?? MACHINE_PROFILE_TEMPLATES.grblMm!;
    const post = postProcessToGcode(plan, machine);

    const segments: CamToolpathSegment[] = plan.moves.map((m) => ({
      motion: m.kind === 'rapid' || m.kind === 'retract' ? 'rapid' : 'linear',
      to: m.to,
      feedRateMmMin: m.feedRateMmMin,
    }));

    return {
      postProcessor: machine.name,
      segments,
      gcode: post.gcode,
      estimatedDurationSec: plan.stats.estimatedDurationSec,
    };
  },
};
