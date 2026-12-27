'use strict';

const path = require('path');
const { homedir } = require('os');

const candidates = [
  'marked',
  path.join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/marked'),
];

for (const candidate of candidates) {
  try {
    const { marked } = require(candidate);
    if (typeof marked?.use === 'function') {
      module.exports = marked;
      return;
    }
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
}
throw new Error('请安装支持 marked.use 的 marked 版本。');
