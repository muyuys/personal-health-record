// Run the same classic scripts loaded by React, independent of Node's ESM mode.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadAsset(name, symbol) {
  const filename = path.join(__dirname, '../frontend/public/assets', name + '.js');
  const source = fs.readFileSync(filename, 'utf8');
  const run = vm.compileFunction(source + '\nreturn ' + symbol + ';', ['window', 'module'], { filename });
  return run({}, undefined);
}

module.exports = {
  parser: () => loadAsset('parse', 'window.LabParse'),
  metrics: () => loadAsset('metrics', 'HealthMetrics'),
  markdown: () => loadAsset('markdown', 'window.MD'),
};
