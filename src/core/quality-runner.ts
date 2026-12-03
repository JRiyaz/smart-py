import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { QualityIssue, QualityToolSpec } from './quality-tools.js';

export type QualityEnvironment = '.venv' | 'uv';

export interface ToolInvocation {
  readonly command: string;
  readonly args: readonly string[];
}

export interface ProcessResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly failure?: 'missing' | 'timeout' | 'cancelled' | 'failed';
}

export interface ProcessOptions {
  readonly cwd: string;
  readonly input?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export type QualityRunResult =
  | { readonly ok: true; readonly issues: QualityIssue[] }
  | { readonly ok: false; readonly error: string };

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 32 * 1024 * 1024;

export function resolveInvocation(
  environment: QualityEnvironment,
  tool: string,
  args: readonly string[],
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): ToolInvocation {
  if (environment === 'uv') return { command: 'uv', args: ['run', tool, ...args] };
  const windows = platform === 'win32';
  const { join } = windows ? path.win32 : path.posix;
  return { command: join(workspaceRoot, '.venv', windows ? 'Scripts' : 'bin', windows ? `${tool}.exe` : tool), args };
}

export function runProcess(command: string, args: readonly string[], options: ProcessOptions): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
        ...(options.signal && { signal: options.signal }),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ stdout, stderr, exitCode: 0 });
        if (typeof error.code === 'number') return resolve({ stdout, stderr, exitCode: error.code });
        const failure = error.name === 'AbortError' ? 'cancelled'
          : error.killed ? 'timeout'
            : error.code === 'ENOENT' ? 'missing' : 'failed';
        resolve({ stdout, stderr: stderr || error.message, exitCode: null, failure });
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input);
  });
}

export interface QualityRunRequest {
  readonly spec: QualityToolSpec;
  readonly environment: QualityEnvironment;
  readonly workspaceRoot: string;
  readonly filename: string;
  readonly userArgs: readonly string[];
  readonly text: string;
  /** Analyse a temporary copy of `text` (notebook cells, untitled or unsaved buffers) for tools that can't read stdin. */
  readonly useTempFile?: boolean;
  readonly signal?: AbortSignal;
}

function describeFailure(spec: Pick<QualityToolSpec, 'id' | 'installHint'>, environment: QualityEnvironment, result: ProcessResult): string {
  switch (result.failure) {
    case 'missing':
      return environment === 'uv'
        ? `Could not start "uv run ${spec.id}". Install uv and the tool in the project (${spec.installHint}).`
        : `${spec.id} was not found in .venv. Create the virtual environment and install it (${spec.installHint}), or set pycharmLite.quality.environment to "uv".`;
    case 'timeout':
      return `${spec.id} timed out.`;
    case 'cancelled':
      return `${spec.id} was cancelled.`;
    default: {
      const detail = result.stderr.trim().split(/\r?\n/).slice(-3).join(' ');
      return `${spec.id} failed${detail ? `: ${detail}` : '.'}`;
    }
  }
}

export async function runQualityTool(request: QualityRunRequest): Promise<QualityRunResult> {
  const tempDir = !request.spec.stdin && request.useTempFile
    ? await mkdtemp(path.join(tmpdir(), 'pycharm-lite-'))
    : undefined;
  try {
    let filename = request.filename;
    if (tempDir) {
      filename = path.join(tempDir, 'cell.py');
      await writeFile(filename, request.text, 'utf8');
    }
    return await execute(request, filename);
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}

async function execute(request: QualityRunRequest, filename: string): Promise<QualityRunResult> {
  const { spec, environment } = request;
  const invocation = resolveInvocation(environment, spec.id, spec.buildArgs(request.userArgs, filename), request.workspaceRoot);
  const result = await runProcess(invocation.command, invocation.args, {
    cwd: request.workspaceRoot,
    ...(spec.stdin && { input: request.text }),
    ...(request.signal && { signal: request.signal }),
  });
  if (result.failure) return { ok: false, error: describeFailure(spec, environment, result) };
  try {
    if (!result.stdout.trim() && result.exitCode !== 0 && result.stderr.trim()) {
      return { ok: false, error: describeFailure(spec, environment, result) };
    }
    return { ok: true, issues: spec.parse(result.stdout) };
  } catch {
    return { ok: false, error: describeFailure(spec, environment, result) };
  }
}

export async function runFormatter(request: {
  readonly environment: QualityEnvironment;
  readonly workspaceRoot: string;
  readonly args: readonly string[];
  readonly text: string;
  readonly installHint: string;
  readonly signal?: AbortSignal;
}): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string }> {
  const invocation = resolveInvocation(request.environment, 'ruff', request.args, request.workspaceRoot);
  const result = await runProcess(invocation.command, invocation.args, {
    cwd: request.workspaceRoot,
    input: request.text,
    ...(request.signal && { signal: request.signal }),
  });
  if (result.failure || result.exitCode !== 0) {
    const spec = { id: 'ruff', installHint: request.installHint } as const;
    return { ok: false, error: describeFailure(spec, request.environment, result.failure ? result : { ...result, failure: 'failed' }) };
  }
  return { ok: true, text: result.stdout };
}
