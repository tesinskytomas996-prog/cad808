import fs from 'node:fs';
import path from 'node:path';
import type { ProfileRecord } from '../src/data/cortizo/schema';
import {
  inspectWasmAndNativeTargetBridge,
  runReactiveGraphToCodeFinalIntegration,
} from '../src/app/finalDeploymentIntegration';

const TARGET_CORTIZO_PROFILES: readonly ProfileRecord[] = [
  {
    schemaVersion: 1,
    code: 'CORT-7011',
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: 'Obvodový rám COR 70 Evolution',
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 48] },
        { kind: 'line', start: [70, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  },
  {
    schemaVersion: 1,
    code: 'CORT-7022',
    category: 'mullion',
    system: 'COR 70 Evolution',
    type: 'transom',
    descriptionCs: 'Středový sloupek COR 70 Evolution',
    descriptionEs: '',
    weightGPerM: 1920,
    surfaceDm2PerM: 5.2,
    depthMm: 70,
    ptmMm: 32,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 62] },
        { kind: 'line', start: [70, 62], end: [0, 62] },
        { kind: 'line', start: [0, 62], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  },
];

async function main(): Promise<void> {
  const root = process.cwd();
  const viteConfigPath = path.resolve(root, 'vite.config.ts');
  const pkgPath = path.resolve(root, 'package.json');

  const viteSource = fs.readFileSync(viteConfigPath, 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
    readonly dependencies?: Record<string, string>;
  };

  const hasWasmInclude = viteSource.includes('**/*.wasm');
  const hasEs2022Target = viteSource.includes("target: 'es2022'");
  const hasCoopCoep =
    viteSource.includes('Cross-Origin-Opener-Policy') &&
    viteSource.includes('Cross-Origin-Embedder-Policy');
  const hasOpenCascadeDep = Boolean(pkgJson.dependencies?.['opencascade.js']);

  const bridge = inspectWasmAndNativeTargetBridge();
  const integrationReport = await runReactiveGraphToCodeFinalIntegration(TARGET_CORTIZO_PROFILES);

  const allPassed =
    hasWasmInclude &&
    hasEs2022Target &&
    hasCoopCoep &&
    hasOpenCascadeDep &&
    bridge.productionTargetReady &&
    integrationReport.deploymentReady;

  console.log(
    JSON.stringify(
      {
        targetTriple: bridge.config.targetTriple,
        executionMode: bridge.activeExecutionMode,
        linkedChunks: bridge.config.linkedNativeModules.map((m) => m.chunkName),
        viteChecks: {
          hasWasmInclude,
          hasEs2022Target,
          hasCoopCoep,
          hasOpenCascadeDep,
        },
        integrationReport,
        allPassed,
      },
      null,
      2,
    ),
  );

  if (!allPassed) {
    process.exitCode = 1;
  }
}

void main();
