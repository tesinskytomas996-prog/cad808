import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(process.cwd(), 'src');

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null = regex.exec(source);
  while (match !== null) {
    const spec = match[1];
    if (spec) {
      specs.push(spec);
    }
    match = regex.exec(source);
  }
  return specs;
}

function resolveRelativeTarget(filePath: string, spec: string): string | null {
  if (!spec.startsWith('.')) {
    return null;
  }
  return path.relative(SRC_ROOT, path.resolve(path.dirname(filePath), spec)).replace(/\\/g, '/');
}

describe('architecture/layer-boundaries', () => {
  it('enforces strict isolation across src/data, src/kernel, src/render, src/extensions, and src/app', () => {
    const violations: string[] = [];
    const files = collectSourceFiles(SRC_ROOT);

    for (const file of files) {
      const relFile = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
      const layer = relFile.split('/')[0];
      const source = fs.readFileSync(file, 'utf8');
      const specs = extractImportSpecifiers(source);

      for (const spec of specs) {
        const target = resolveRelativeTarget(file, spec);
        const targetLayer = target ? target.split('/')[0] : null;

        // OpenCascade.js smí být importováno výhradně uvnitř src/kernel
        if ((spec === 'opencascade.js' || spec.startsWith('opencascade.js/')) && layer !== 'kernel') {
          violations.push(`${relFile}: zakázaný import "${spec}" mimo src/kernel`);
        }

        if (layer === 'data') {
          if (spec === 'three' || spec.startsWith('three/')) {
            violations.push(`${relFile}: src/data nesmí importovat Three.js ("${spec}")`);
          }
          if (targetLayer && targetLayer !== 'data') {
            violations.push(`${relFile}: src/data nesmí importovat vrstvu "${targetLayer}" ("${spec}")`);
          }
        }

        if (layer === 'render') {
          if (targetLayer && (targetLayer === 'data' || targetLayer === 'app' || targetLayer === 'extensions')) {
            violations.push(`${relFile}: src/render nesmí importovat vrstvu "${targetLayer}" ("${spec}")`);
          }
        }

        if (layer === 'extensions') {
          if (spec === 'three' || spec.startsWith('three/')) {
            violations.push(`${relFile}: src/extensions nesmí importovat Three.js ("${spec}")`);
          }
          if (targetLayer && (targetLayer === 'render' || targetLayer === 'app')) {
            violations.push(`${relFile}: src/extensions nesmí importovat vrstvu "${targetLayer}" ("${spec}")`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
