import {
  mat4RotationX,
  mat4RotationY,
  mat4Translation,
  multiplyMat4,
  type Mat4,
} from './kinematics';

/**
 * Kinematické vazby pantů, kliky a uzamykacích čepů pro realistickou simulaci
 * otevírání a vyklápění okna (turn-tilt).
 *
 * Bezpečnostní blokování (mishandling interlock):
 * - Při zavřené klice (0°) jsou uzamykací čepy zataženy a brání otevření i vyklopení.
 * - Při otvíravé poloze kliky (90°) je povolen boční pant (osa Y), vyklopení je zablokováno.
 * - Při výklopné poloze kliky (180°) jsou povoleny sklopné nůžky (osa X), boční otevření je zablokováno.
 * - Pokud je křídlo otevřené/vyklopené, změna polohy kliky je zablokována.
 */

export type WindowHandlePosition = 'closed' | 'turn' | 'tilt';

export interface WindowKinematicsConfig {
  readonly sashWidthMm: number;
  readonly sashHeightMm: number;
  readonly maxTurnAngleDeg?: number;
  readonly maxTiltAngleDeg?: number;
  /** Počet uzamykacích čepů podél obvodu křídla. */
  readonly lockCamCount?: number;
  /** Maximální posun táhla/čepu zámku při odemčení (mm). */
  readonly lockCamStrokeMm?: number;
}

export interface WindowKinematicsState {
  readonly handlePosition: WindowHandlePosition;
  readonly handleAngleDeg: number; // 0 = zavřeno, 90 = otvíravé, 180 = výklopné
  readonly turnAngleDeg: number;
  readonly tiltAngleDeg: number;
  readonly lockEngaged: boolean;
  readonly lockCamOffsetMm: number;
  readonly sideHingeActive: boolean;
  readonly tiltScissorsActive: boolean;
  readonly sashWorldMatrix: Mat4;
  readonly interlockMessage_cs: string | null;
}

export interface WindowKinematicsCommand {
  readonly handlePosition?: WindowHandlePosition;
  readonly turnAngleDeg?: number;
  readonly tiltAngleDeg?: number;
}

export function createInitialWindowKinematicsState(): WindowKinematicsState {
  return {
    handlePosition: 'closed',
    handleAngleDeg: 0,
    turnAngleDeg: 0,
    tiltAngleDeg: 0,
    lockEngaged: true,
    lockCamOffsetMm: 0,
    sideHingeActive: false,
    tiltScissorsActive: false,
    sashWorldMatrix: mat4Translation(0, 0, 0),
    interlockMessage_cs: null,
  };
}

function handleAngleFromPosition(pos: WindowHandlePosition): number {
  switch (pos) {
    case 'closed':
      return 0;
    case 'turn':
      return 90;
    case 'tilt':
      return 180;
  }
}

function computeSashMatrix(
  config: WindowKinematicsConfig,
  turnAngleDeg: number,
  tiltAngleDeg: number,
): Mat4 {
  if (Math.abs(turnAngleDeg) > 1e-4) {
    // Boční pant na levé hraně křídla: otočení kolem osy Y
    const pivotX = -config.sashWidthMm * 0.5;
    const toPivot = mat4Translation(-pivotX, 0, 0);
    const rot = mat4RotationY(turnAngleDeg);
    const fromPivot = mat4Translation(pivotX, 0, 0);
    return multiplyMat4(fromPivot, multiplyMat4(rot, toPivot));
  }

  if (Math.abs(tiltAngleDeg) > 1e-4) {
    // Spodní pant na dolní hraně křídla: vyklopení kolem osy X
    const pivotY = -config.sashHeightMm * 0.5;
    const toPivot = mat4Translation(0, -pivotY, 0);
    const rot = mat4RotationX(tiltAngleDeg);
    const fromPivot = mat4Translation(0, pivotY, 0);
    return multiplyMat4(fromPivot, multiplyMat4(rot, toPivot));
  }

  return mat4Translation(0, 0, 0);
}

/**
 * Vyhodnotí další kinematický stav okenního křídla se zapnutými mechanickými vazbami
 * mezi klikou, zámkem (čepy), bočním pantem a výklopnými nůžkami.
 */
export function stepWindowKinematics(
  current: WindowKinematicsState,
  command: WindowKinematicsCommand,
  config: WindowKinematicsConfig,
): WindowKinematicsState {
  const maxTurn = config.maxTurnAngleDeg ?? 110;
  const maxTilt = config.maxTiltAngleDeg ?? 15;
  const camStroke = config.lockCamStrokeMm ?? 18;
  const messages: string[] = [];

  let nextHandlePos = current.handlePosition;
  let nextTurn = current.turnAngleDeg;
  let nextTilt = current.tiltAngleDeg;

  const isCurrentlyOpen = current.turnAngleDeg > 0.1 || current.tiltAngleDeg > 0.1;

  // 1. Požadavek na změnu polohy kliky (pojistka chybné manipulace)
  if (command.handlePosition && command.handlePosition !== current.handlePosition) {
    if (isCurrentlyOpen) {
      messages.push('Pojistka kování: klikou nelze otáčet, dokud je křídlo otevřené nebo vyklopené.');
    } else {
      nextHandlePos = command.handlePosition;
      // Při změně polohy kliky v zavřeném stavu zůstanou úhly nulové
      nextTurn = 0;
      nextTilt = 0;
    }
  }

  const lockEngaged = nextHandlePos === 'closed';
  const sideHingeActive = nextHandlePos === 'turn';
  const tiltScissorsActive = nextHandlePos === 'tilt';
  const lockCamOffsetMm = lockEngaged ? 0 : nextHandlePos === 'turn' ? camStroke * 0.5 : camStroke;

  // 2. Otvíravý pohyb (boční pant)
  if (command.turnAngleDeg !== undefined) {
    if (lockEngaged && command.turnAngleDeg > 0.1) {
      messages.push('Zámek je aktivní: nejprve otočte kliku do polohy "otvíravé" (90°).');
      nextTurn = 0;
    } else if (!sideHingeActive && command.turnAngleDeg > 0.1) {
      messages.push('Boční pant je blokován: klika není v otvíravé poloze (90°).');
      nextTurn = 0;
    } else {
      nextTurn = Math.max(0, Math.min(maxTurn, command.turnAngleDeg));
      if (nextTurn > 0.1) nextTilt = 0;
    }
  }

  // 3. Výklopný pohyb (spodní pant + sklopné nůžky)
  if (command.tiltAngleDeg !== undefined) {
    if (lockEngaged && command.tiltAngleDeg > 0.1) {
      messages.push('Zámek je aktivní: nejprve otočte kliku do polohy "výklopné" (180°).');
      nextTilt = 0;
    } else if (!tiltScissorsActive && command.tiltAngleDeg > 0.1) {
      messages.push('Výklopné nůžky jsou blokovány: klika není ve výklopné poloze (180°).');
      nextTilt = 0;
    } else {
      nextTilt = Math.max(0, Math.min(maxTilt, command.tiltAngleDeg));
      if (nextTilt > 0.1) nextTurn = 0;
    }
  }

  return {
    handlePosition: nextHandlePos,
    handleAngleDeg: handleAngleFromPosition(nextHandlePos),
    turnAngleDeg: Math.round(nextTurn * 100) / 100,
    tiltAngleDeg: Math.round(nextTilt * 100) / 100,
    lockEngaged,
    lockCamOffsetMm: Math.round(lockCamOffsetMm * 100) / 100,
    sideHingeActive,
    tiltScissorsActive,
    sashWorldMatrix: computeSashMatrix(config, nextTurn, nextTilt),
    interlockMessage_cs: messages.length > 0 ? messages.join(' ') : null,
  };
}
