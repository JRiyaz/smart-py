import * as vscode from 'vscode';
import type { Node } from 'web-tree-sitter';
import { collectKnownIdentifiers, findStringNodeAtOffset } from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';

const INTERPOLATION_CANDIDATE_RE = /(?<!\{)\{\s*([A-Za-z_]\w*)(?:\.[A-Za-z_]\w*|\[[^\]]+\])*(?:![rsa])?(?::[^{}]*)?\}/g;

export interface FStringUpgradeEdit {
  readonly row: number;
  readonly column: number;
}

export async function planAutoFStringUpgrade(
  engine: PythonAstEngine,
  sourceText: string,
  offset: number,
  document?: { readonly uri: string; readonly version: number },
): Promise<FStringUpgradeEdit | null> {
  if (document) {
    return engine.readDocument(document.uri, document.version, sourceText, (tree) =>
      readAutoFStringUpgrade(tree.rootNode, offset),
    );
  }
  const tree = await engine.parseTransient(sourceText);
  if (!tree) {
    return null;
  }

  try {
    return readAutoFStringUpgrade(tree.rootNode, offset);
  } finally {
    tree.delete();
  }
}

function readAutoFStringUpgrade(root: Node, offset: number): FStringUpgradeEdit | null {
  const strInfo = findStringNodeAtOffset(root, offset);
  if (!strInfo || /[fbu]/i.test(strInfo.prefix)) return null;

  const candidateIdents = [...strInfo.contentText.matchAll(INTERPOLATION_CANDIDATE_RE)].map((match) => match[1]);
  if (!candidateIdents.length) return null;

  const knownIdentifiers = collectKnownIdentifiers(root, strInfo);
  if (!candidateIdents.some((id) => id !== undefined && knownIdentifiers.has(id))) return null;

  return { row: strInfo.startPosition.row, column: strInfo.startPosition.column };
}

export function registerAutoFStringListener(
  engine: PythonAstEngine = sharedAstEngine,
): vscode.Disposable {
  let applyingUpgrade = false;

  return vscode.workspace.onDidChangeTextDocument(async (event) => {
    if (applyingUpgrade || event.document.languageId !== 'python') {
      return;
    }

    const config = vscode.workspace.getConfiguration('pycharmLite', event.document.uri);
    if (!config.get<boolean>('enableAutoFString', false)) {
      return;
    }

    if (
      event.reason === vscode.TextDocumentChangeReason.Undo ||
      event.reason === vscode.TextDocumentChangeReason.Redo
    ) {
      return;
    }
    if (event.contentChanges.length !== 1) {
      return;
    }

    const change = event.contentChanges[0];
    if (!change || change.text.length === 0 || change.text.length > 32) {
      return;
    }

    // Cheap line-level check before touching AST
    const lineText = event.document.lineAt(change.range.start.line).text;
    if (!lineText.includes('{') || !lineText.includes('}') || !/['"]/.test(lineText)) {
      return;
    }

    const probeOffset = Math.max(
      0,
      event.document.offsetAt(change.range.start) + change.text.length - 1,
    );
    const requestedVersion = event.document.version;
    const upgrade = await planAutoFStringUpgrade(engine, event.document.getText(), probeOffset, {
      uri: event.document.uri.toString(),
      version: requestedVersion,
    });
    // Document changed while parsing: the planned position is stale
    if (!upgrade || event.document.version !== requestedVersion) {
      return;
    }

    const edit = new vscode.WorkspaceEdit();
    edit.insert(event.document.uri, new vscode.Position(upgrade.row, upgrade.column), 'f');

    applyingUpgrade = true;
    try {
      await vscode.workspace.applyEdit(edit);
    } finally {
      applyingUpgrade = false;
    }
  });
}
