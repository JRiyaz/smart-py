import * as vscode from 'vscode';
import { sharedAstEngine } from './core/parser.js';
import { registerAutoFStringListener } from './features/auto-fstring.js';
import { PyCharmLiteCodeActionProvider } from './features/code-actions.js';
import { registerSmartCommands } from './features/commands.js';
import { registerDebugConsoleColors } from './features/debug-console-colors.js';
import { registerDocstringColors } from './features/docstring-colors.js';
import { registerDocstringHints } from './features/docstring-hints.js';
import { registerQualityChecks } from './features/quality-checks.js';
import { registerRunFile } from './features/run-file.js';
import { suggestRuffExtension } from './features/ruff-suggestion.js';
import { registerSettingsGroups } from './features/settings-groups.js';
import { PostfixCompletionProvider } from './features/postfix-provider.js';
import { SmartSignatureCompletionProvider } from './features/signature-provider.js';
import { registerSyntaxSelectionCommands } from './features/syntax-selection-command.js';
import { registerMoveStatementCommands } from './features/move-statement-command.js';
import { registerPytestSkeletonCommand } from './features/pytest-skeleton-command.js';

const PYTHON_SELECTOR: vscode.DocumentSelector = [
  { language: 'python', scheme: 'file' },
  { language: 'python', scheme: 'untitled' },
  { language: 'python', scheme: 'vscode-notebook-cell' },
];

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const distPath = vscode.Uri.joinPath(context.extensionUri, 'dist').fsPath;
  sharedAstEngine.configureBaseDir(distPath);

  const postfixProvider = vscode.languages.registerCompletionItemProvider(
    PYTHON_SELECTOR,
    new PostfixCompletionProvider(sharedAstEngine),
    '.',
  );

  const signatureProvider = vscode.languages.registerCompletionItemProvider(
    PYTHON_SELECTOR,
    new SmartSignatureCompletionProvider(sharedAstEngine),
    ' ',
    '_',
    '"',
    "'",
  );

  const codeActionProvider = vscode.languages.registerCodeActionsProvider(
    PYTHON_SELECTOR,
    new PyCharmLiteCodeActionProvider(sharedAstEngine),
    {
      providedCodeActionKinds: PyCharmLiteCodeActionProvider.providedCodeActionKinds,
    },
  );

  const autoFStringDisposable = registerAutoFStringListener(sharedAstEngine);
  const commandDisposables = registerSmartCommands(sharedAstEngine);

  const cacheEvictionDisposable = vscode.workspace.onDidCloseTextDocument((doc) => {
    if (doc.languageId === 'python') {
      sharedAstEngine.evictDocument(doc.uri.toString());
    }
  });

  context.subscriptions.push(
    postfixProvider,
    signatureProvider,
    codeActionProvider,
    autoFStringDisposable,
    cacheEvictionDisposable,
    ...commandDisposables,
    ...registerSyntaxSelectionCommands(sharedAstEngine),
    ...registerMoveStatementCommands(sharedAstEngine),
    registerPytestSkeletonCommand(sharedAstEngine),
    registerDocstringHints(sharedAstEngine, PYTHON_SELECTOR),
    ...registerQualityChecks(sharedAstEngine),
    ...registerRunFile(),
    registerDocstringColors(sharedAstEngine, PYTHON_SELECTOR),
    registerDebugConsoleColors(context.globalState),
    registerSettingsGroups(context.globalState),
    { dispose: () => sharedAstEngine.dispose() },
  );

  void suggestRuffExtension(context.globalState);
}

export function deactivate(): void {
  sharedAstEngine.dispose();
}
