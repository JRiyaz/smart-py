import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { registerRunFile } from '../../src/features/run-file.js';
import {
  commands, createMockDocument, createMockEditor, debugConfigProviders, mockConfigValues, Position, shownMessages, showMockEditors,
  startedDebugSessions,
} from '../__mocks__/vscode.js';

const uvResult = vi.hoisted(() => ({ error: null as Error | null, stdout: '' }));
vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, _args: string[], _opts: object, done: (error: Error | null, stdout: string) => void) =>
    done(uvResult.error, uvResult.stdout),
}));

afterEach(() => {
  showMockEditors();
  mockConfigValues.clear();
  startedDebugSessions.length = 0;
  shownMessages.length = 0;
  uvResult.error = null;
  uvResult.stdout = '';
});

function open(uri?: string) {
  const editor = createMockEditor(createMockDocument('print(1)', uri), new Position(0, 0));
  showMockEditors(editor);
  return editor;
}

it('offers Run Py / Debug Py as debug configurations that start debugpy sessions', async () => {
  debugConfigProviders.length = 0;
  const disposables = registerRunFile();
  try {
    open();
    expect(debugConfigProviders.map(({ type, kind }) => [type, kind])).toEqual([['pycharm-lite', 2]]);
    const { provider } = debugConfigProviders[0]!;
    expect(provider.provideDebugConfigurations({}).map((c: { name: string }) => c.name)).toEqual(['Run Py', 'Debug Py']);
    expect(provider.provideDebugConfigurations(undefined)).toEqual([]);
    expect(provider.resolveDebugConfiguration(undefined, { mode: 'run' })).toBeUndefined();
    expect(provider.resolveDebugConfiguration(undefined, { mode: 'debug' })).toBeUndefined();
    await vi.waitFor(() => expect(startedDebugSessions).toHaveLength(2));
    expect(startedDebugSessions.map(({ config }) => config)).toMatchObject([
      { type: 'debugpy', noDebug: true, console: 'internalConsole' },
      { type: 'debugpy', noDebug: false, console: 'internalConsole' },
    ]);
  } finally {
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('runs without debugging and debugs with the configured interpreter and console', async () => {
  const disposables = registerRunFile();
  try {
    open();
    uvResult.stdout = 'warning\n/cache/uv/bin/python\n';
    mockConfigValues.set('run.environment', 'uv');
    mockConfigValues.set('run.console', 'integratedTerminal');
    await commands.executeCommand('pycharmLite.runCurrentFile');
    await commands.executeCommand('pycharmLite.debugCurrentFile');
    expect(startedDebugSessions.map(({ config }) => config)).toMatchObject([
      { noDebug: true, python: '/cache/uv/bin/python', console: 'integratedTerminal', type: 'debugpy' },
      { noDebug: false },
    ]);
  } finally {
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('does not start a session when uv cannot resolve the interpreter', async () => {
  const disposables = registerRunFile();
  try {
    open();
    mockConfigValues.set('run.environment', 'uv');
    uvResult.error = new Error('spawn uv ENOENT');
    await commands.executeCommand('pycharmLite.runCurrentFile');
    uvResult.error = null;
    await commands.executeCommand('pycharmLite.runCurrentFile');
    expect(startedDebugSessions).toHaveLength(0);
    expect(shownMessages.at(-1)).toMatchObject({ level: 'error' });
  } finally {
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('passes the run settings and only includes an env file that exists', async () => {
  const disposables = registerRunFile();
  const dir = await mkdtemp(path.join(tmpdir(), 'pcl-run-'));
  const envFile = path.join(dir, '.env');
  try {
    open();
    mockConfigValues.set('run.args', ['--fast']);
    mockConfigValues.set('run.env', { MODE: 'dev' });
    mockConfigValues.set('run.justMyCode', false);
    mockConfigValues.set('run.envFile', envFile);
    await commands.executeCommand('pycharmLite.debugCurrentFile');
    await writeFile(envFile, 'A=1\n');
    await commands.executeCommand('pycharmLite.debugCurrentFile');
    const [missing, present] = startedDebugSessions.map(({ config }) => config);
    expect(missing).toMatchObject({ args: ['--fast'], env: { MODE: 'dev' }, justMyCode: false });
    expect(missing).not.toHaveProperty('envFile');
    expect(present).toMatchObject({ envFile });
  } finally {
    disposables.forEach(({ dispose }) => dispose());
    await rm(dir, { recursive: true, force: true });
  }
});

it('reports a failed debug session start', async () => {
  const disposables = registerRunFile();
  try {
    const editor = createMockEditor(createMockDocument('print(1)'), new Position(0, 0));
    Object.assign(editor.document.uri, { fsPath: 'fail' });
    showMockEditors(editor);
    mockConfigValues.set('run.envFile', '');
    await commands.executeCommand('pycharmLite.debugCurrentFile');
    expect(shownMessages.at(-1)).toMatchObject({ level: 'error' });
  } finally {
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('saves a dirty file first and rejects untitled buffers', async () => {
  const disposables = registerRunFile();
  try {
    const editor = open();
    let saved = 0;
    Object.assign(editor.document, { isDirty: true, save: async () => ++saved > 0 });
    await commands.executeCommand('pycharmLite.runCurrentFile');
    expect(saved).toBe(1);
    expect(startedDebugSessions).toHaveLength(1);

    Object.assign(editor.document, { save: async () => false });
    await commands.executeCommand('pycharmLite.runCurrentFile');
    expect(startedDebugSessions).toHaveLength(1);

    open('untitled:///Untitled-2');
    await commands.executeCommand('pycharmLite.runCurrentFile');
    expect(startedDebugSessions).toHaveLength(1);
    expect(shownMessages.at(-1)?.text).toContain('saved Python file');
  } finally {
    disposables.forEach(({ dispose }) => dispose());
  }
});
