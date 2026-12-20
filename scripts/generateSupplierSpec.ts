import fs from 'node:fs';
import path from 'node:path';
import { generateSupplierSpecMarkdown } from '../src/data/supplierSpec';

const outPath = path.resolve(process.cwd(), 'docs/SUPPLIER_DATA_SPEC.md');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, generateSupplierSpecMarkdown(), 'utf8');
console.log(`Vygenerována specifikace: ${path.relative(process.cwd(), outPath)}`);
