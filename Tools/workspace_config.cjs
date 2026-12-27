'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function loadWorkspace() {
  const venv = path.join(__dirname, '..', 'server', '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const python = process.env.HEALTH_PYTHON || (fs.existsSync(venv) ? venv : 'python');
  const result = spawnSync(python, [path.join(__dirname, 'workspace_config.py')], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || '无法加载工作区配置。');
  return JSON.parse(result.stdout);
}

function requireWorkspace() {
  const workspace = loadWorkspace();
  if (!workspace) throw new Error('请先设置 HEALTH_CONFIG 指向外部 TOML 配置。');
  return workspace;
}

module.exports = { loadWorkspace, requireWorkspace };
