import * as vscode from 'vscode';
import { planMoveStatement } from '../core/move-statement.js';
import type { PythonAstEngine } from '../core/parser.js';

export function registerMoveStatementCommands(engine: PythonAstEngine): vscode.Disposable[] {
  return (['up', 'down'] as const).map((direction) =>
    vscode.commands.registerCommand(`pycharmLite.moveStatement${direction === 'up' ? 'Up' : 'Down'}`, async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'python' || editor.selections.length !== 1) return;
      const { document, selection } = editor;
      const version = document.version;
      const text = document.getText();
      const start = document.offsetAt(selection.start);
      const end = document.offsetAt(selection.end);
      const plan = await engine.readDocument(document.uri.toString(), version, text, (tree) =>
        planMoveStatement(tree.rootNode, text, start, end, direction),
      );
      if (!plan || document.version !== version || vscode.window.activeTextEditor !== editor ||
        editor.selections.length !== 1 || !editor.selection.isEqual(selection)) return;
      const applied = await editor.edit((builder) => {
        builder.replace(new vscode.Range(document.positionAt(plan.start), document.positionAt(plan.end)), plan.newText);
      });
      if (!applied) return;
      editor.selection = new vscode.Selection(document.positionAt(plan.selectionStart), document.positionAt(plan.selectionEnd));
    }),
  );
}
