import * as vscode from 'vscode';
import type { PythonAstEngine } from '../core/parser.js';
import { findSyntaxSibling } from '../core/syntax-selection.js';

export function registerSyntaxSelectionCommands(engine: PythonAstEngine): vscode.Disposable[] {
  return (['next', 'previous'] as const).map((direction) =>
    vscode.commands.registerCommand(`pycharmLite.select${direction === 'next' ? 'Next' : 'Previous'}SyntaxSibling`, async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'python') return;
      const { document, selections } = editor;
      const version = document.version;
      const offsets = selections.map(({ start, end }) => [document.offsetAt(start), document.offsetAt(end)] as const);
      const matches = await engine.readDocument(document.uri.toString(), version, document.getText(), (tree) =>
        offsets.map(([start, end]) => findSyntaxSibling(tree.rootNode, start, end, direction)),
      );
      if (!matches || document.version !== version || vscode.window.activeTextEditor !== editor ||
        editor.selections.length !== selections.length ||
        !editor.selections.every((selection, index) => selection.isEqual(selections[index]!))) return;
      editor.selections = matches.map((match, index) => match
        ? new vscode.Selection(document.positionAt(match.start), document.positionAt(match.end))
        : selections[index]!);
    }),
  );
}
