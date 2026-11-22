// For vm-based harnesses: shared/ornament.ts + shared/panel.ts as one script, imports and
// `export` keywords removed. Supply pi-tui helpers (mixColors, colorToRgb, …) in the context.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const load = name => stripTypeScriptTypes(readFileSync(new URL(`../shared/${name}`, import.meta.url), 'utf8'))
	.replace(/^import [^;]*;\n/gm, '').replace(/export (const|function) /g, '$1 ');
export const panelSource = () => load('ornament.ts') + '\n' + load('panel.ts');
