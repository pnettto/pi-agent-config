#!/usr/bin/env node
// Render a shared panel with mock data to stdout (full ANSI), to view in Ghostty without deploying.
// Usage: node scripts/visual-preview.mjs <panel|all|list> [--width N] [--rows N] [--light]
// Needs Pi's node_modules: PI_NODE_MODULES=/path/to/node_modules, else ~/.pi/agent/install is used.
const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : fallback; };
const name = args.find((a, i) => !a.startsWith('--') && !['--width', '--rows'].includes(args[i - 1])) ?? 'list';
const { fixtures, renderFixture } = await import('../extensions/tests/visual-fixtures.mjs');
// Lane fixtures (Wave 2): lane C registers itself on import; B and E export their maps.
await import('../extensions/tests/visual-lane-c-fixtures.mjs');
Object.assign(fixtures, (await import('../extensions/tests/visual-lane-b-fixtures.mjs')).laneBFixtures);
Object.assign(fixtures, (await import('../extensions/tests/visual-lane-e-fixtures.mjs')).fixtures);
{
	const { jiti, keys, root } = await import('../extensions/tests/visual-fixtures.mjs');
	const { loadThemeFromPath } = await import(`${root}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
	const themesDir = new URL('../themes/', import.meta.url).pathname;
	fixtures.moods = async (host, theme) => {
		const moods = await jiti.import('../moods.ts');
		const themes = new Map(['aurora', 'ember', 'tide', 'paper'].map(n => [n, loadThemeFromPath(`${themesDir}${n}.json`)]));
		return moods.createMoodPanel(host, theme, keys, () => {}, { themes, auto: false, now: () => new Date() });
	};
}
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
