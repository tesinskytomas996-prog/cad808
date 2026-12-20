import { Home, RotateCcw, RotateCw } from 'lucide-react';

interface ViewCubeProps {
  /** Jednotkový směr z cíle ke kameře (synchronizován s OrbitControls). */
  readonly cameraDirection: readonly [number, number, number];
  readonly theme: 'light' | 'dark';
  readonly onSelectDirection: (dx: number, dy: number, dz: number) => void;
  readonly onRotateStep: (dAzimuthDeg: number, dPolarDeg: number) => void;
  readonly onHome: () => void;
}

/**
 * Interaktivní 3D pohledová kostka (ViewCube) v rohu viewportu.
 * Klik na stranu, hranu nebo roh plynule natočí kameru; šipky otáčejí po krocích.
 */
export function ViewCube({
  cameraDirection,
  theme,
  onSelectDirection,
  onRotateStep,
  onHome,
}: ViewCubeProps) {
  const [dx, dy, dz] = cameraDirection;
  const yawDeg = (Math.atan2(dx, dz) * 180) / Math.PI;
  const pitchDeg = (Math.asin(Math.max(-1, Math.min(1, dy))) * 180) / Math.PI;

  const isDark = theme === 'dark';
  const faceBase = isDark
    ? 'border-slate-500/80 bg-slate-800/90 text-slate-200 hover:bg-blue-600/85 hover:text-white'
    : 'border-slate-400/90 bg-slate-100/95 text-slate-700 hover:bg-blue-600 hover:text-white';
  const btnCls = isDark
    ? 'border-slate-600 bg-slate-800/90 text-slate-300 hover:bg-slate-700 hover:text-white'
    : 'border-slate-300 bg-white/90 text-slate-600 hover:bg-slate-100 hover:text-slate-950';

  const half = 28;
  const faces: ReadonlyArray<{
    readonly label: string;
    readonly transform: string;
    readonly dir: readonly [number, number, number];
    readonly title: string;
  }> = [
    { label: 'PŘEDNÍ', title: 'Pohled zepředu', transform: `translateZ(${half}px)`, dir: [0, 0.08, 1] },
    { label: 'ZADNÍ', title: 'Pohled zezadu', transform: `rotateY(180deg) translateZ(${half}px)`, dir: [0, 0.08, -1] },
    { label: 'PRAVÝ', title: 'Pohled zprava', transform: `rotateY(90deg) translateZ(${half}px)`, dir: [1, 0.08, 0] },
    { label: 'LEVÝ', title: 'Pohled zleva', transform: `rotateY(-90deg) translateZ(${half}px)`, dir: [-1, 0.08, 0] },
    { label: 'HORNÍ', title: 'Pohled shora', transform: `rotateX(90deg) translateZ(${half}px)`, dir: [0, 1, 0.01] },
    { label: 'DOLNÍ', title: 'Pohled zdola', transform: `rotateX(-90deg) translateZ(${half}px)`, dir: [0, 0.35, 1] },
  ];

  return (
    <div
      className="pointer-events-auto absolute top-3 right-3 z-20 flex flex-col items-end gap-1.5 select-none"
      aria-label="Pohledová kostka"
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          title="Izometrický pohled (Home)"
          onClick={onHome}
          className={`cursor-pointer rounded border p-1 shadow-sm ${btnCls}`}
        >
          <Home className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Otočit pohled vlevo o 45°"
          onClick={() => onRotateStep(-45, 0)}
          className={`cursor-pointer rounded border p-1 shadow-sm ${btnCls}`}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Otočit pohled vpravo o 45°"
          onClick={() => onRotateStep(45, 0)}
          className={`cursor-pointer rounded border p-1 shadow-sm ${btnCls}`}
        >
          <RotateCw className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        className="relative flex h-[76px] w-[76px] items-center justify-center"
        style={{ perspective: '320px' }}
      >
        <div
          className="relative h-[56px] w-[56px]"
          style={{
            transformStyle: 'preserve-3d',
            transform: `rotateX(${-pitchDeg}deg) rotateY(${-yawDeg}deg)`,
          }}
        >
          {faces.map((face) => (
            <button
              key={face.label}
              type="button"
              title={face.title}
              onClick={() => onSelectDirection(face.dir[0], face.dir[1], face.dir[2])}
              style={{ transform: face.transform }}
              className={`absolute inset-0 flex cursor-pointer items-center justify-center border text-[9px] font-bold tracking-tight transition-colors ${faceBase}`}
            >
              {face.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-0.5 text-[10px]">
        <button
          type="button"
          title="Izometrický roh (+X, +Y, +Z)"
          onClick={() => onSelectDirection(0.84, 0.62, 0.92)}
          className={`cursor-pointer rounded border px-1.5 py-0.5 font-mono ${btnCls}`}
        >
          ISO
        </button>
        <button
          type="button"
          title="Hrana Přední-Horní"
          onClick={() => onSelectDirection(0, 0.72, 0.72)}
          className={`cursor-pointer rounded border px-1.5 py-0.5 font-mono ${btnCls}`}
        >
          P-H
        </button>
        <button
          type="button"
          title="Hrana Pravá-Přední"
          onClick={() => onSelectDirection(0.72, 0.15, 0.72)}
          className={`cursor-pointer rounded border px-1.5 py-0.5 font-mono ${btnCls}`}
        >
          Pr-P
        </button>
      </div>
    </div>
  );
}
