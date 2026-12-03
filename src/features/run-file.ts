import { access } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { buildRunConfig, resolveEnvFilePath } from '../core/run-config.js';
import type { RunConsole, RunEnvironment } from '../core/run-config.js';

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
    const debugConfig = buildRunConfig({
      environment: config.get<RunEnvironment>('run.environment', '.venv'),
      console: config.get<RunConsole>('run.console', 'internalConsole'),
      root,
      file: document.uri.fsPath,
      args: config.get<string[]>('run.args', []),
      pythonArgs: config.get<string[]>('run.pythonArgs', []),
      env: config.get<Record<string, string>>('run.env', {}),
      justMyCode: config.get<boolean>('run.justMyCode', true),
      ...(hasEnvFile && { envFile }),
    });
    const started = await vscode.debug.startDebugging(folder, { ...debugConfig, noDebug });
    if (!started) void vscode.window.showErrorMessage('PyCharm Lite: could not start the Python debug session. Check that the Python Debugger extension is installed.');
  };

  return [
    vscode.commands.registerCommand('pycharmLite.runCurrentFile', () => start(true)),
    vscode.commands.registerCommand('pycharmLite.debugCurrentFile', () => start(false)),
  ];
}
