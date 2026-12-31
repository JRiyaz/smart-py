import path from 'node:path';
import * as vscode from 'vscode';
import type { PythonAstEngine } from '../core/parser.js';
import { planPytestFile, planPytestSkeleton, pytestTargetFor } from '../core/pytest-skeleton.js';
import type { OffsetEdit } from '../core/refactor-utils.js';

const PREFIX = 'PyCharm Lite:';

export function registerPytestSkeletonCommand(engine: PythonAstEngine): vscode.Disposable {
  return vscode.commands.registerCommand('pycharmLite.generatePytestSkeleton', async () => {
    const editor = vscode.window.activeTextEditor;
    const document = editor?.document;
    const folder = document && vscode.workspace.getWorkspaceFolder(document.uri);
    if (!editor || !document || document.languageId !== 'python' || document.uri.scheme !== 'file' || !folder) {
      void vscode.window.showInformationMessage(`${PREFIX} open a saved Python file in a workspace folder to generate tests.`);
      return;
    }
    const target = pytestTargetFor(path.relative(folder.uri.fsPath, document.uri.fsPath));
    if (!target) {
      void vscode.window.showWarningMessage(`${PREFIX} can't derive a test module for this file (test files, files outside the workspace, and non-identifier paths are skipped).`);
      return;
    }

    const version = document.version;
    const offset = document.offsetAt(editor.selection.active);
    const plan = await engine.readDocument(document.uri.toString(), version, document.getText(), (tree) =>
      planPytestSkeleton(tree.rootNode, offset));
    if (document.version !== version) return;
    if (!plan) {
      void vscode.window.showInformationMessage(`${PREFIX} place the cursor inside a function, method, or class.`);
      return;
    }

    const testUri = vscode.Uri.joinPath(folder.uri, ...target.testPath.split('/'));
    const existing = await vscode.workspace.openTextDocument(testUri).then((opened) => opened, () => undefined);
    const edit = new vscode.WorkspaceEdit();
    let edits: OffsetEdit[] | null | undefined;
    if (existing) {
      const eol = existing.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const source = existing.getText();
      edits = await engine.readDocument(testUri.toString(), existing.version, source, (tree) =>
        planPytestFile(plan, target.module, eol, { root: tree.rootNode, source }));
      if (edits && !edits.length) {
        void vscode.window.showInformationMessage(`${PREFIX} ${target.testPath} already has tests for '${plan.symbol}'.`);
        await vscode.window.showTextDocument(existing);
        return;
      }
    } else {
      edit.createFile(testUri, { ignoreIfExists: true });
      edits = planPytestFile(plan, target.module, document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n', null);
    }
    if (!edits) {
      void vscode.window.showWarningMessage(`${PREFIX} couldn't safely extend ${target.testPath}; add the tests manually.`);
      return;
    }

    const base = existing ?? { positionAt: () => new vscode.Position(0, 0) };
    for (const { start, end, text } of edits) {
      edit.replace(testUri, new vscode.Range(base.positionAt(start), base.positionAt(end)), text);
    }
    if (!await vscode.workspace.applyEdit(edit)) {
      void vscode.window.showErrorMessage(`${PREFIX} could not update ${target.testPath}.`);
      return;
    }
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(testUri));
  });
}
