import path from 'node:path';
import { expect, it } from 'vitest';
import { buildRunConfig, resolveEnvFilePath } from '../../src/core/run-config.js';

it('uses the project .venv interpreter with platform-specific paths', () => {
  const base = { environment: '.venv', file: 'C:\\app\\main.py', console: 'internalConsole' } as const;
  expect(buildRunConfig({ ...base, root: 'C:\\app', platform: 'win32' })).toEqual({
    name: 'Run main.py', type: 'debugpy', request: 'launch', program: 'C:\\app\\main.py',
    console: 'internalConsole', cwd: 'C:\\app', python: 'C:\\app\\.venv\\Scripts\\python.exe', justMyCode: true,
  });
  expect(buildRunConfig({ ...base, root: '/app', file: '/app/main.py', platform: 'linux' }).python).toBe('/app/.venv/bin/python');
});

it('launches through uv run when requested', () => {
  const config = buildRunConfig({ environment: 'uv', root: '/app', file: '/app/main.py', console: 'integratedTerminal', platform: 'linux' });
  expect(config).toMatchObject({ python: ['uv', 'run'], console: 'integratedTerminal', cwd: '/app', justMyCode: true });
  expect(config).not.toHaveProperty('args');
  expect(config).not.toHaveProperty('env');
  expect(config).not.toHaveProperty('envFile');
});

it('keeps interpreter flags away from uv by naming python explicitly', () => {
  const config = buildRunConfig({
    environment: 'uv', root: '/app', file: '/app/main.py', console: 'internalConsole', platform: 'linux', pythonArgs: ['-X', 'dev'],
  });
  expect(config.python).toEqual(['uv', 'run', 'python']);
});

it('includes the optional arguments, environment, env file and justMyCode only when set', () => {
  const config = buildRunConfig({
    environment: '.venv', root: '/app', file: '/app/main.py', console: 'internalConsole', platform: 'linux',
    args: ['--fast'], pythonArgs: ['-X', 'dev'], env: { MODE: 'dev' }, envFile: '/app/.env', justMyCode: false,
  });
  expect(config).toMatchObject({
    args: ['--fast'], pythonArgs: ['-X', 'dev'], env: { MODE: 'dev' }, envFile: '/app/.env', justMyCode: false,
  });
});

it('resolves variables and relative paths in the env file path', () => {
  expect(resolveEnvFilePath('${workspaceFolder}/.env', '/app')).toBe('/app/.env');
  expect(resolveEnvFilePath('${fileDirname}/.env', '/app', '/app/src')).toBe('/app/src/.env');
  expect(resolveEnvFilePath('', '/app')).toBe('');
  expect(resolveEnvFilePath('config/.env', '/app')).toBe(path.join('/app', 'config/.env'));
  expect(resolveEnvFilePath('/etc/app.env', '/app')).toBe('/etc/app.env');
});
