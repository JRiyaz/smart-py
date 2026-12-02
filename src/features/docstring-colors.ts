import * as vscode from 'vscode';
import { findMultilineDocstrings } from '../core/docstring-ranges.js';
import type { PythonAstEngine } from '../core/parser.js';

const SETTING = 'pycharmLite.enableDocstringColors';

export function registerDocstringColors(engine: PythonAstEngine, selector: vscode.DocumentSelector): vscode.Disposable {
  let enabled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let decoration: vscode.TextEditorDecorationType | undefined;
  const pending = new Set<vscode.TextDocument>();
  const styled = new WeakMap<vscode.TextEditor, {
    document: vscode.TextDocument;
    version: number;
    style: vscode.TextEditorDecorationType;
  }>();

  async function render(): Promise<void> {
    const style = decoration;
    if (!style) return;
    const documents = [...pending];
    pending.clear();
    const visible = vscode.window.visibleTextEditors;
    await Promise.all(documents.map(async (document) => {
      const editors = visible.filter((editor) => editor.document === document &&
        (styled.get(editor)?.document !== document || styled.get(editor)?.version !== document.version ||
          styled.get(editor)?.style !== style));
      if (!editors.length) return;
      const version = document.version;
      const ranges = await engine.readDocument(document.uri.toString(), version, document.getText(), (tree) =>
        findMultilineDocstrings(tree.rootNode),
      );
      if (!ranges || decoration !== style || document.isClosed || document.version !== version) return;
      const decorations = ranges.map(({ start, end }) => new vscode.Range(document.positionAt(start), document.positionAt(end)));
      for (const editor of editors) {
        if (!vscode.window.visibleTextEditors.includes(editor) || editor.document !== document) continue;
        editor.setDecorations(style, decorations);
        styled.set(editor, { document, version, style });
      }
    }));
  }

  function schedule(documents: Iterable<vscode.TextDocument>): void {
    if (!enabled) return;
    for (const document of documents) {
      if (vscode.languages.match(selector, document)) pending.add(document);
    }
    if (!pending.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void render().catch((error: unknown) => console.error('[pycharm-lite] Docstring styling failed:', error));
    }, 100);
  }

  function configure(): void {
    const next = vscode.workspace.getConfiguration('pycharmLite').get('enableDocstringColors', false);
    if (enabled === next) return;
    enabled = next;
    if (enabled) {
      decoration = vscode.window.createTextEditorDecorationType({ color: '#5F826B', fontStyle: 'italic' });
      schedule(vscode.window.visibleTextEditors.map((editor) => editor.document));
    } else {
      clearTimeout(timer);
      pending.clear();
      decoration?.dispose();
      decoration = undefined;
    }
  }

  const subscriptions = [
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(SETTING)) configure();
    }),
    vscode.window.onDidChangeVisibleTextEditors((editors) => schedule(editors.map((editor) => editor.document))),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (enabled && contentChanges.length && vscode.window.visibleTextEditors.some((editor) => editor.document === document)) {
        schedule([document]);
      }
    }),
  ];
  configure();
  return vscode.Disposable.from(...subscriptions, {
    dispose: () => {
      clearTimeout(timer);
      pending.clear();
      decoration?.dispose();
      decoration = undefined;
    },
  });
}
