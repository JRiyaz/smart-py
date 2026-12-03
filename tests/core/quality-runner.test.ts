import * as childProcess from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveInvocation, runFormatter, runProcess, runQualityTool } from '../../src/core/quality-runner.js';
import { QUALITY_TOOLS } from '../../src/core/quality-tools.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

const execFile = vi.mocked(childProcess.execFile);
const real = execFile.getMockImplementation()!;

type Callback = (error: (Error & { code?: number | string; killed?: boolean }) | null, stdout: string, stderr: string) => void;

function fake(error: (Error & { code?: number | string; killed?: boolean }) | null, stdout = '', stderr = '') {
  const stdin = { on: vi.fn(), end: vi.fn() };
  execFile.mockImplementationOnce(((_command: string, _args: string[], _options: unknown, callback: Callback) => {
    callback(error, stdout, stderr);
    return { stdin };
  }) as unknown as typeof childProcess.execFile);
  return stdin;
}

const failure = (message: string, extra: object = {}) => Object.assign(new Error(message), extra);

afterEach(() => {
  execFile.mockReset();
  execFile.mockImplementation(real);
});

describe('resolveInvocation', () => {
  it('launches tools from the project .venv for the current platform', () => {
    expect(resolveInvocation('.venv', 'ruff', ['check'], 'C:\\proj', 'win32')).toEqual({
      command: 'C:\\proj\\.venv\\Scripts\\ruff.exe', args: ['check'],
    });
    expect(resolveInvocation('.venv', 'ruff', ['check'], '/proj', 'linux')).toEqual({
      command: '/proj/.venv/bin/ruff', args: ['check'],
    });
  });

  it('runs through uv when requested', () => {
    expect(resolveInvocation('uv', 'mypy', ['--strict', 'a.py'], '/proj')).toEqual({
      command: 'uv', args: ['run', 'mypy', '--strict', 'a.py'],
    });
  });
});

describe('runProcess', () => {
  it('captures output, input and exit codes from a real process', async () => {
    const script = 'process.stdin.on("data", (d) => process.stdout.write(String(d).toUpperCase())).on("end", () => process.exit(3));';
    const result = await runProcess(process.execPath, ['-e', script], { cwd: process.cwd(), input: 'abc' });
    expect(result).toMatchObject({ stdout: 'ABC', exitCode: 3 });
    expect(await runProcess(process.execPath, ['-e', ''], { cwd: process.cwd() })).toMatchObject({ exitCode: 0 });
  });

  it('classifies spawn failures', async () => {
    expect(await runProcess('definitely-not-a-real-tool', [], { cwd: process.cwd() })).toMatchObject({ failure: 'missing', exitCode: null });
    const controller = new AbortController();
    controller.abort();
    expect(await runProcess(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { cwd: process.cwd(), signal: controller.signal }))
      .toMatchObject({ failure: 'cancelled' });
    expect(await runProcess(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { cwd: process.cwd(), timeoutMs: 50 }))
      .toMatchObject({ failure: 'timeout' });
    fake(failure('boom'), '', '');
    expect(await runProcess('x', [], { cwd: '.' })).toMatchObject({ failure: 'failed', stderr: 'boom' });
  });
});

describe('runQualityTool', () => {
  const request = {
    spec: QUALITY_TOOLS.ruff,
    environment: '.venv',
    workspaceRoot: '/proj',
    filename: 'a.py',
    userArgs: ['--select', 'E'],
    text: 'x=1',
  } as const;

  it('feeds the buffer to stdin tools and parses their output despite a non-zero exit', async () => {
    const stdin = fake(failure('exit 1', { code: 1 }), JSON.stringify([{ code: 'E1', message: 'm', location: { row: 1, column: 1 } }]));
    const result = await runQualityTool(request);
    expect(result).toMatchObject({ ok: true, issues: [{ code: 'E1' }] });
    expect(stdin.end).toHaveBeenCalledWith('x=1');
  });

  it('does not feed stdin tools that read the saved file', async () => {
    const stdin = fake(null, '');
    expect(await runQualityTool({ ...request, spec: QUALITY_TOOLS.mypy })).toEqual({ ok: true, issues: [] });
    expect(stdin.end).toHaveBeenCalledWith(undefined);
    expect(execFile.mock.calls[0]?.[1]).toContain('a.py');
  });

  it('analyses a temporary copy for file-based tools and removes it afterwards', async () => {
    let tempFile = '';
    execFile.mockImplementationOnce(((_command: string, args: string[], _options: unknown, callback: Callback) => {
      tempFile = args.at(-1)!;
      expect(readFileSync(tempFile, 'utf8')).toBe('x=1');
      callback(null, '', '');
      return { stdin: { on: vi.fn(), end: vi.fn() } };
    }) as unknown as typeof childProcess.execFile);
    await runQualityTool({ ...request, spec: QUALITY_TOOLS.mypy, useTempFile: true });
    expect(tempFile.endsWith('cell.py')).toBe(true);
    expect(existsSync(tempFile)).toBe(false);

    fake(null, '[]');
    await runQualityTool({ ...request, useTempFile: true });
    expect(execFile.mock.calls.at(-1)?.[1]).toContain('a.py');
  });

  it('passes cancellation signals through and ignores stdin pipe errors', async () => {
    const { signal } = new AbortController();
    const stdin = fake(null, '[]');
    expect(await runQualityTool({ ...request, signal })).toEqual({ ok: true, issues: [] });
    expect(execFile.mock.calls[0]?.[2]).toMatchObject({ signal });
    expect(() => (stdin.on.mock.calls[0]?.[1] as () => void)()).not.toThrow();
  });

  it('explains missing tools for each environment', async () => {
    fake(failure('nope', { code: 'ENOENT' }));
    expect(await runQualityTool(request)).toEqual({ ok: false, error: expect.stringContaining('not found in .venv') });
    fake(failure('nope', { code: 'ENOENT' }));
    expect(await runQualityTool({ ...request, environment: 'uv' })).toEqual({ ok: false, error: expect.stringContaining('uv run ruff') });
  });

  it('reports timeouts, cancellation, stderr-only failures and unparsable output', async () => {
    fake(failure('t', { killed: true }));
    expect(await runQualityTool(request)).toEqual({ ok: false, error: 'ruff timed out.' });
    fake(failure('a', { name: 'AbortError' }));
    expect(await runQualityTool(request)).toEqual({ ok: false, error: 'ruff was cancelled.' });
    fake(failure('x', { code: 2 }), '', 'error: unknown option\n');
    expect(await runQualityTool(request)).toEqual({ ok: false, error: 'ruff failed: error: unknown option' });
    fake(null, 'not json');
    expect(await runQualityTool(request)).toEqual({ ok: false, error: 'ruff failed.' });
  });
});

describe('runFormatter', () => {
  const request = { environment: '.venv', workspaceRoot: '/proj', args: ['format', '-'], text: 'x=1', installHint: 'uv add --dev ruff' } as const;

  it('returns the formatted text', async () => {
    fake(null, 'x = 1\n');
    expect(await runFormatter(request)).toEqual({ ok: true, text: 'x = 1\n' });
    const { signal } = new AbortController();
    fake(null, 'y');
    await runFormatter({ ...request, signal });
    expect(execFile.mock.calls[1]?.[2]).toMatchObject({ signal });
  });

  it('reports non-zero exits and spawn failures', async () => {
    fake(failure('x', { code: 2 }), '', 'error: Failed to parse');
    expect(await runFormatter(request)).toEqual({ ok: false, error: 'ruff failed: error: Failed to parse' });
    fake(failure('nope', { code: 'ENOENT' }));
    expect(await runFormatter(request)).toMatchObject({ ok: false, error: expect.stringContaining('not found in .venv') });
  });
});
