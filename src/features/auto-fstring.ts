import * as vscode from 'vscode';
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
): Promise<FStringUpgradeEdit | null> {
  const tree = await engine.parseTransient(sourceText);
  if (!tree) {
    return null;
  }

  try {
    const strInfo = findStringNodeAtOffset(tree.rootNode, offset);
    if (!strInfo) {
      return null;
    }

    const lowerPrefix = strInfo.prefix.toLowerCase();
    // Skip if already an f-string or byte/unicode string (Python forbids bf"..." and uf"...")
    if (lowerPrefix.includes('f') || lowerPrefix.includes('b') || lowerPrefix.includes('u')) {
      return null;
    }

    // Must contain `{identifier}` (excluding escaped `{{` and `}}`)
    const candidateIdents: string[] = [];
    for (const match of strInfo.contentText.matchAll(INTERPOLATION_CANDIDATE_RE)) {
      if (match[1]) {
        candidateIdents.push(match[1]);
      }
    }

    if (candidateIdents.length === 0) {
      return null;
    }

    // Verify at least one interpolated symbol exists in the file outside this string literal
    const knownIdentifiers = collectKnownIdentifiers(tree.rootNode, {
      startIndex: strInfo.startIndex,
      endIndex: strInfo.endIndex,
    });

    const hasKnownSymbol = candidateIdents.some((id) => knownIdentifiers.has(id));
    if (!hasKnownSymbol) {
      return null;
    }

    return {
      row: strInfo.startPosition.row,
      column: strInfo.startPosition.column,
    };
  } finally {
    tree.delete();
  }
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
    const upgrade = await planAutoFStringUpgrade(engine, event.document.getText(), probeOffset);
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
