/**
 * Deterministický správce paměti pro OpenCascade.js objekty v Emscripten heapu.
 * Každý alokovaný C++ objekt je registrován a uvolněn přes delete() v LIFO pořadí.
 */

export interface DeletableOcctObject {
  delete(): void;
}

export class OcctScope {
  private readonly items: DeletableOcctObject[] = [];

  track<T extends DeletableOcctObject>(obj: T): T {
    this.items.push(obj);
    return obj;
  }

  dispose(): void {
    while (this.items.length > 0) {
      const item = this.items.pop();
      if (!item) continue;
      try {
        item.delete();
      } catch {
        // Bezpečný fallback, pokud byl handle uvolněn dříve.
      }
    }
  }
}

export function withOcctScope<T>(fn: (scope: OcctScope) => T): T {
  const scope = new OcctScope();
  try {
    return fn(scope);
  } finally {
    scope.dispose();
  }
}
