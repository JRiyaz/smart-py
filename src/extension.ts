import * as vscode from 'vscode';
import { sharedAstEngine } from './core/parser.js';
import { registerAutoFStringListener } from './features/auto-fstring.js';
import { PyCharmLiteCodeActionProvider } from './features/code-actions.js';
import { registerSmartCommands } from './features/commands.js';
import { PostfixCompletionProvider } from './features/postfix-provider.js';
import { SmartSignatureCompletionProvider } from './features/signature-provider.js';
import { registerSyntaxSelectionCommands } from './features/syntax-selection-command.js';

const PYTHON_SELECTOR: vscode.DocumentSelector = [
  { language: 'python', scheme: 'file' },
  { language: 'python', scheme: 'untitled' },
  { language: 'python', scheme: 'vscode-notebook-cell' },
];

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const distPath = vscode.Uri.joinPath(context.extensionUri, 'dist').fsPath;
  sharedAstEngine.configureBaseDir(distPath);

  // Warm up WASM parser asynchronously without blocking activation
  void sharedAstEngine.ensureParser().catch((err: unknown) => {
    console.error('[pycharm-lite] Failed to initialize Tree-sitter WASM:', err);
  });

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
    { dispose: () => sharedAstEngine.dispose() },
  );
}

export function deactivate(): void {
  sharedAstEngine.dispose();
}
