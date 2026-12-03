import path from 'node:path';

export type RunEnvironment = '.venv' | 'uv';
export type RunConsole = 'internalConsole' | 'integratedTerminal' | 'externalTerminal';

export interface RunConfigInput {
  readonly environment: RunEnvironment;
  readonly root: string;
  readonly file: string;
  readonly console: RunConsole;
  readonly platform?: NodeJS.Platform;
  readonly args?: readonly string[];
  readonly pythonArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** Interpreter resolved through `uv run`; required when `environment` is `uv`. */
  readonly uvPython?: string;
  /** Absolute path of an existing env file; omitted when there is none. */
  readonly envFile?: string;
  readonly justMyCode?: boolean;
}

export interface RunDebugConfiguration {
  readonly name: string;
  readonly type: 'debugpy';
  readonly request: 'launch';
  readonly program: string;
  readonly console: RunConsole;
  readonly cwd: string;
  /** debugpy requires a plain interpreter path here, not a command list. */
  readonly python: string;
  readonly justMyCode: boolean;
  readonly args?: readonly string[];
  readonly pythonArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly envFile?: string;
}

/** Expands `${workspaceFolder}` and `${fileDirname}`; a relative result is resolved against the workspace root. */
export function resolveEnvFilePath(template: string, root: string, fileDir = root): string {
  const expanded = template
    .replaceAll('${workspaceFolder}', root)
    .replaceAll('${workspaceRoot}', root)
    .replaceAll('${fileDirname}', fileDir);
  return expanded === '' || path.isAbsolute(expanded) ? expanded : path.join(root, expanded);
}

/** Builds the debugpy launch configuration that mirrors the "Run Current File" launch.json entry. */
export function buildRunConfig({
  environment, root, file, console, platform = process.platform, args, pythonArgs, env, envFile, justMyCode = true, uvPython,
}: RunConfigInput): RunDebugConfiguration {
  const windows = platform === 'win32';
  const { join, basename } = windows ? path.win32 : path.posix;
  const python = environment === 'uv' && uvPython
    ? uvPython
    : join(root, '.venv', windows ? 'Scripts' : 'bin', windows ? 'python.exe' : 'python');
  return {
    name: `Run ${basename(file)}`,
    type: 'debugpy',
    request: 'launch',
    program: file,
    console,
    cwd: root,
    python,
    justMyCode,
    ...(args?.length && { args }),
    ...(pythonArgs?.length && { pythonArgs }),
    ...(env && Object.keys(env).length > 0 && { env }),
    ...(envFile && { envFile }),
  };
}
