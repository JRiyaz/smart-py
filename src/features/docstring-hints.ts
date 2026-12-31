import * as vscode from 'vscode';
import { collectDocstringHints } from '../core/docstring-parameters.js';
import type { PythonAstEngine } from '../core/parser.js';

const SETTING = 'enableDocstringHints';

export function docstringHintsEnabled(document: vscode.TextDocument): boolean {
  return vscode.workspace.getConfiguration('pycharmLite', document.uri).get(SETTING, false);
}

export function registerDocstringHints(engine: PythonAstEngine, selector: vscode.DocumentSelector): vscode.Disposable {
  const collection = vscode.languages.createDiagnosticCollection('pycharm-lite-docstrings');
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;

  function cancel(uri: string): void {
    clearTimeout(pending.get(uri));
    pending.delete(uri);
  }

  function cancelAll(): void {
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }

  async function refresh(document: vscode.TextDocument, uri: string): Promise<void> {
    const version = document.version;
    const source = document.getText();
    if (!source.includes('def')) return;
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const hints = await engine.readDocument(uri, version, source, (tree) => collectDocstringHints(tree.rootNode, source, eol));
    if (!hints || disposed || document.isClosed || document.version !== version || !docstringHintsEnabled(document)) return;

    collection.set(document.uri, hints.map(({ start, end, message }) => {
      const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
      const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Hint);
      diagnostic.source = 'PyCharm Lite';
      return diagnostic;
    }));
  }

  function schedule(document: vscode.TextDocument): void {
    if (!vscode.languages.match(selector, document) || !docstringHintsEnabled(document)) return;
    const uri = document.uri.toString();
    cancel(uri);
    collection.delete(document.uri);
    pending.set(uri, setTimeout(() => {
      pending.delete(uri);
      void refresh(document, uri).catch((error: unknown) => console.error('[pycharm-lite] Docstring hints failed:', error));
    }, 150));
  }

  const registration = vscode.Disposable.from(
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) schedule(document);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      cancel(document.uri.toString());
      collection.delete(document.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(`pycharmLite.${SETTING}`)) return;
      cancelAll();
      collection.clear();
      for (const document of vscode.workspace.textDocuments) schedule(document);
    }),
    { dispose: () => {
      disposed = true;
      cancelAll();
      collection.dispose();
    } },
  );
  for (const document of vscode.workspace.textDocuments) schedule(document);
  return registration;
}
