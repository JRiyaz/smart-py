import * as vscode from 'vscode';

export const RUFF_EXTENSION_ID = 'charliermarsh.ruff';
export const RUFF_DISMISSED_KEY = 'ruffSuggestionDismissed';
const INSTALL = 'Install Ruff';
const DISMISS = "Don't ask again";

export async function suggestRuffExtension(state: vscode.Memento): Promise<void> {
  if (state.get<boolean>(RUFF_DISMISSED_KEY) || vscode.extensions.getExtension(RUFF_EXTENSION_ID)) return;
  const choice = await vscode.window.showInformationMessage(
    'PyCharm Lite formats Python with Ruff on save, but the Ruff extension is not installed.',
    INSTALL,
    DISMISS,
  );
  if (choice === INSTALL) {
    await vscode.commands.executeCommand('workbench.extensions.installExtension', RUFF_EXTENSION_ID);
  } else if (choice === DISMISS) {
    await state.update(RUFF_DISMISSED_KEY, true);
  }
}
