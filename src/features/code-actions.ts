import * as vscode from 'vscode';
import {
  findStringNodeAtOffset,
  resolveMethodScopeContext,
} from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import { cyclePythonQuotes } from '../core/text-utils.js';

export interface PlannedInitAssignment {
  readonly unassignedNames: readonly string[];
  readonly receiverName: string;
  readonly insertRow: number;
  readonly replacePassRow: number | null;
  readonly bodyIndent: string;
}

export async function planInitFieldAssignments(
  engine: PythonAstEngine,
  sourceText: string,
  row: number,
  column: number,
  uri = 'transient://init.py',
  version = 1,
): Promise<PlannedInitAssignment | null> {
  const tree = await engine.parseDocument(uri, version, sourceText);
  if (!tree) {
    return null;
  }

  const scope = resolveMethodScopeContext(tree.rootNode, sourceText, row, column);
  const fn = scope.enclosingFunction;
  if (!scope.enclosingClass || fn?.name !== '__init__') {
    return null;
  }

  const receiverName = fn.params[0]?.name ?? 'self';
  const unassigned = fn.params
    .slice(1)
    .filter((p) => !p.isVariadic && p.name !== '_' && !fn.existingSelfAttrs.has(p.name))
    .map((p) => p.name);

  if (unassigned.length === 0) {
    return null;
  }

  const lines = sourceText.split(/\r?\n/);
  const targetLine = lines[fn.bodyInsertRow]?.trim() ?? '';
  const replacePassRow = targetLine === 'pass' || targetLine === '...' ? fn.bodyInsertRow : null;

  return {
    unassignedNames: unassigned,
    receiverName,
    insertRow: fn.bodyInsertRow,
    replacePassRow,
    bodyIndent: fn.bodyIndent,
  };
}

export class PyCharmLiteCodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
    vscode.CodeActionKind.RefactorRewrite,
  ];

  readonly #engine: PythonAstEngine;

  constructor(engine: PythonAstEngine = sharedAstEngine) {
    this.#engine = engine;
  }

  async provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
  ): Promise<vscode.CodeAction[] | undefined> {
    const config = vscode.workspace.getConfiguration('pycharmLite', document.uri);
    if (!config.get<boolean>('enableCodeActions', true)) {
      return undefined;
    }

    const sourceText = document.getText();
    const uri = document.uri.toString();
    const tree = await this.#engine.parseDocument(uri, document.version, sourceText);
    if (!tree) {
      return undefined;
    }

    const actions: vscode.CodeAction[] = [];
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';

    // 1. __init__ parameter -> self.param = param auto-assignment
    const initPlan = await planInitFieldAssignments(
      this.#engine,
      sourceText,
      range.start.line,
      range.start.character,
      uri,
      document.version,
    );

    if (initPlan) {
      const assignLines = initPlan.unassignedNames
        .map((name) => `${initPlan.bodyIndent}${initPlan.receiverName}.${name} = ${name}`)
        .join(eol);

      const actionTitle =
        initPlan.unassignedNames.length === 1
          ? `Assign field '${initPlan.receiverName}.${initPlan.unassignedNames[0]} = ${initPlan.unassignedNames[0]}'`
          : `Initialize ${initPlan.unassignedNames.length} fields on '${initPlan.receiverName}' (${initPlan.unassignedNames.join(', ')})`;

      const action = new vscode.CodeAction(actionTitle, vscode.CodeActionKind.QuickFix);
      const edit = new vscode.WorkspaceEdit();

      if (initPlan.replacePassRow !== null) {
        const passLine = document.lineAt(initPlan.replacePassRow);
        edit.replace(document.uri, passLine.range, assignLines);
      } else {
        edit.insert(
          document.uri,
          new vscode.Position(initPlan.insertRow, 0),
          `${assignLines}${eol}`,
        );
      }

      action.edit = edit;
      action.isPreferred = true;
      actions.push(action);
    }

    // 2. Cycle string quotes ('...' <-> "..." <-> """...""")
    const offset = document.offsetAt(range.start);
    const strInfo = findStringNodeAtOffset(tree.rootNode, offset);
    if (strInfo) {
      const cycled = cyclePythonQuotes(strInfo.fullText);
      if (cycled && cycled !== strInfo.fullText) {
        const previewQuote = cycled.startsWith(strInfo.prefix + '"""')
          ? '"""..."""'
          : cycled.startsWith(strInfo.prefix + "'''")
            ? "'''...'''"
            : cycled.startsWith(strInfo.prefix + '"')
              ? '"..."'
              : "'...'";

        const quoteAction = new vscode.CodeAction(
          `Cycle string quotes to ${strInfo.prefix}${previewQuote}`,
          vscode.CodeActionKind.RefactorRewrite,
        );
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
          document.uri,
          new vscode.Range(
            new vscode.Position(strInfo.startPosition.row, strInfo.startPosition.column),
            new vscode.Position(strInfo.endPosition.row, strInfo.endPosition.column),
          ),
          cycled,
        );
        quoteAction.edit = edit;
        actions.push(quoteAction);
      }
    }

    return actions.length > 0 ? actions : undefined;
  }
}
