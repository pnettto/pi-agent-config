#!/usr/bin/env node
// Render a shared panel with mock data to stdout (full ANSI), to view in Ghostty without deploying.
// Usage: node scripts/visual-preview.mjs <panel|all|list> [--width N] [--rows N] [--light]
// Needs Pi's node_modules: PI_NODE_MODULES=/path/to/node_modules, else ~/.pi/agent/install is used.
const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : fallback; };
const name = args.find((a, i) => !a.startsWith('--') && !['--width', '--rows'].includes(args[i - 1])) ?? 'list';
const { fixtures, renderFixture } = await import('../extensions/tests/visual-fixtures.mjs');
if (name === 'list' || name === 'help') {
	console.log(`Panels: ${Object.keys(fixtures).join(', ')}, all\nUsage: node scripts/visual-preview.mjs <panel|all> [--width N] [--rows N] [--light]`);
	process.exit(0);
}
const width = flag('--width', Math.min(180, process.stdout.columns ?? 120));
const rows = flag('--rows', Math.max(12, (process.stdout.rows ?? 32) - 2));
const appearance = args.includes('--light') ? 'light' : 'dark';
for (const panel of name === 'all' ? Object.keys(fixtures) : [name]) {
	if (name === 'all') console.log(`\n── ${panel} ──`);
	try { process.stdout.write((await renderFixture(panel, { width, rows, appearance })).join('\n') + '\n'); }
	catch (error) { console.error(error.message); process.exitCode = 1; }
}
