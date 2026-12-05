#!/usr/bin/env node
// Build the standalone DRO player page (dro-player.html) from the
// extension sources: bundle the pure src/*.js modules with a tiny
// CommonJS shim and inline the bundle into the HTML template, so
// the result is a single self-contained file.
'use strict';
const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '..', 'src');
const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();

let bundle = `'use strict';
const __modules = {};
const __cache = {};
function __require(name) {
	const key = name.replace(/^\\.\\//, '').replace(/\\.js$/, '');
	if (__cache[key]) return __cache[key].exports;
	const fn = __modules[key];
	if (!fn) throw new Error('module not found: ' + name);
	const module = { exports: {} };
	__cache[key] = module;
	fn(module, module.exports, __require);
	return module.exports;
}
`;
for (const f of files) {
	const key = f.replace(/\.js$/, '');
	bundle += `__modules[${JSON.stringify(key)}] = function (module, exports, require) {\n`;
	bundle += fs.readFileSync(path.join(srcDir, f), 'utf8');
	bundle += '\n};\n';
}
bundle += 'window.Playback = __require("./playback");\n';

const template = fs.readFileSync(path.join(__dirname, 'player-template.html'), 'utf8');
if (!template.includes('/*__BUNDLE__*/')) {
	throw new Error('template placeholder /*__BUNDLE__*/ not found');
}
const html = template.replace('/*__BUNDLE__*/', () => bundle);
const out = path.join(__dirname, 'dro-player.html');
fs.writeFileSync(out, html);
console.log(`built ${out} (${html.length} bytes, ${files.length} modules bundled)`);
