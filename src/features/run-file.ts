import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { buildRunConfig, resolveEnvFilePath } from '../core/run-config.js';
import type { RunConsole, RunEnvironment } from '../core/run-config.js';

/** Asks `uv run` (which also syncs the project environment) for the interpreter it would use. */
function resolveUvPython(root: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      'uv', ['run', 'python', '-c', 'import sys; print(sys.executable)'],
      { cwd: root, timeout: 120_000, windowsHide: true },
      (error, stdout) => resolve(error ? undefined : stdout.trim().split(/\r?\n/).at(-1) || undefined),
    );
  });
}

const DEBUG_TYPE = 'pycharm-lite';

export function registerRunFile(): vscode.Disposable[] {
  const start = async (noDebug: boolean): Promise<void> => {
    const document = vscode.window.activeTextEditor?.document;
    if (document?.languageId !== 'python' || document.uri.scheme !== 'file') {
      void vscode.window.showInformationMessage('PyCharm Lite: open a saved Python file to run it.');
      return;
    }
    if (document.isDirty && !(await document.save())) return;
    const folder = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.workspace.workspaceFolders?.[0];
    const root = folder?.uri.fsPath ?? path.dirname(document.uri.fsPath);
    const config = vscode.workspace.getConfiguration('pycharmLite');
    const envFile = resolveEnvFilePath(
      config.get<string>('run.envFile', '${workspaceFolder}/.env'), root, path.dirname(document.uri.fsPath),
    );
    const hasEnvFile = envFile !== '' && await access(envFile).then(() => true, () => false);
    const environment = config.get<RunEnvironment>('run.environment', '.venv');
    const uvPython = environment === 'uv' ? await resolveUvPython(root) : undefined;
    if (environment === 'uv' && !uvPython) {
      void vscode.window.showErrorMessage('PyCharm Lite: "uv run python" failed. Install uv and make sure the workspace is a uv project.');
      return;
    }
    const debugConfig = buildRunConfig({
      environment,
      console: config.get<RunConsole>('run.console', 'internalConsole'),
      root,
      file: document.uri.fsPath,
      args: config.get<string[]>('run.args', []),
      pythonArgs: config.get<string[]>('run.pythonArgs', []),
      env: config.get<Record<string, string>>('run.env', {}),
      justMyCode: config.get<boolean>('run.justMyCode', true),
      ...(uvPython && { uvPython }),
      ...(hasEnvFile && { envFile }),
    });
    const started = await vscode.debug.startDebugging(folder, { ...debugConfig, noDebug });
    if (!started) void vscode.window.showErrorMessage('PyCharm Lite: could not start the Python debug session. Check that the Python Debugger extension is installed.');
  };

  // A dynamic provider lists "Run/Debug…" in the Run and Debug picker without touching launch.json;
  // the placeholder session is dropped (undefined) and the real debugpy one is started instead.
  const entries = [
    { name: 'Run Py', type: DEBUG_TYPE, request: 'launch', mode: 'run' },
    { name: 'Debug Py', type: DEBUG_TYPE, request: 'launch', mode: 'debug' },
  ] satisfies vscode.DebugConfiguration[];

  return [
    vscode.commands.registerCommand('pycharmLite.runCurrentFile', () => start(true)),
    vscode.commands.registerCommand('pycharmLite.debugCurrentFile', () => start(false)),
    vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, {
      provideDebugConfigurations: (folder) => (folder ? entries : []),
      resolveDebugConfiguration: (_folder, config) => {
        void start(config.mode !== 'debug');
        return undefined;
      },
    }, vscode.DebugConfigurationProviderTriggerKind.Dynamic),
  ];
}
