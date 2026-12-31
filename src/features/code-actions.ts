import * as vscode from 'vscode';
import type { Node } from 'web-tree-sitter';
import {
  findStringNodeAtOffset,
  resolveMethodScopeContext,
} from '../core/ast-utils.js';
import { planConvertFString } from '../core/convert-fstring.js';
import { planConvertConstructs } from '../core/convert-constructs.js';
import { planConvertMethodKind } from '../core/convert-method-kind.js';
import { planCreateMethodFromUsage } from '../core/create-method-from-usage.js';
import { planDocstringFixes } from '../core/docstring-parameters.js';
import { planExtractMethod } from '../core/extract-method.js';
import { planIntroduceVariable } from '../core/introduce-variable.js';
import { planInvertIf } from '../core/invert-if.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import { planSplitJoinDeclaration } from '../core/split-join-declaration.js';
import { planSplitJoinLines } from '../core/split-join-lines.js';
import { planSurroundWith } from '../core/surround-with.js';
import { cyclePythonQuotes } from '../core/text-utils.js';
import { planUnwrapBlock } from '../core/unwrap-block.js';
import { docstringHintsEnabled } from './docstring-hints.js';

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
  uri?: string,
  version = 1,
): Promise<PlannedInitAssignment | null> {
  if (uri !== undefined) {
    return engine.readDocument(uri, version, sourceText, (tree) =>
      planFromTree(tree.rootNode, sourceText, row, column),
    );
  }
  const tree = await engine.parseTransient(sourceText);
  if (!tree) {
    return null;
  }

  try {
    return planFromTree(tree.rootNode, sourceText, row, column);
  } finally {
    tree.delete();
  }
}

function planFromTree(
  rootNode: Node,
  sourceText: string,
  row: number,
  column: number,
): PlannedInitAssignment | null {
  const scope = resolveMethodScopeContext(rootNode, sourceText, row, column);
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
    vscode.CodeActionKind.RefactorExtract,
    vscode.CodeActionKind.RefactorRewrite,
  ];

  readonly #engine: PythonAstEngine;

  constructor(engine: PythonAstEngine = sharedAstEngine) {
    this.#engine = engine;
  }

  async provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context?: vscode.CodeActionContext,
    token?: vscode.CancellationToken,
  ): Promise<vscode.CodeAction[] | undefined> {
    const config = vscode.workspace.getConfiguration('pycharmLite', document.uri);
    if (!config.get<boolean>('enableCodeActions', true) || token?.isCancellationRequested) {
      return undefined;
    }

    const sourceText = document.getText();
    const version = document.version;
    const start = document.offsetAt(range.start);
    const end = document.offsetAt(range.end);
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const quickFix = !context?.only || context.only.contains(vscode.CodeActionKind.QuickFix);
    const docstringFixes = quickFix && docstringHintsEnabled(document);
    const extract = end > start && (!context?.only || context.only.contains(vscode.CodeActionKind.RefactorExtract));
    const rewrite = !context?.only || context.only.contains(vscode.CodeActionKind.RefactorRewrite);
    const editor = vscode.window.activeTextEditor;
    const tabSize = editor?.document === document ? editor.options.tabSize : undefined;
    const indentUnit = editor?.document === document && editor.options.insertSpaces === false
      ? '\t' : ' '.repeat(typeof tabSize === 'number' && tabSize > 0 ? tabSize : 4);
    const line = document.lineAt(range.start.line).text;
    const plans = await this.#engine.readDocument(document.uri.toString(), version, sourceText, (tree) => {
      if (token?.isCancellationRequested || document.version !== version) return null;
      const root = tree.rootNode;
      return {
        init: quickFix ? planFromTree(root, sourceText, range.start.line, range.start.character) : null,
        docstrings: docstringFixes ? planDocstringFixes(root, sourceText, start, end, eol, indentUnit) : [],
        introduce: extract ? planIntroduceVariable(root, sourceText, start, end, eol) : null,
        extractMethod: extract ? planExtractMethod(root, sourceText, start, end, indentUnit, eol) : null,
        string: rewrite ? findStringNodeAtOffset(root, start) : null,
        surround: rewrite && end > start ? planSurroundWith(root, sourceText, start, end, indentUnit, eol) : [],
        unwrap: rewrite && end === start ? planUnwrapBlock(root, sourceText, start, eol) : null,
        invert: rewrite && end === start ? planInvertIf(root, sourceText, start) : null,
        constructs: rewrite && end === start ? planConvertConstructs(root, sourceText, start, eol, indentUnit) : [],
        methodKinds: rewrite && end === start && config.get<boolean>('enableMethodKindConversion', true)
          ? planConvertMethodKind(root, sourceText, start, eol) : [],
        declarations: rewrite && end === start ? planSplitJoinDeclaration(root, sourceText, start, eol) : [],
        lines: rewrite && end === start ? planSplitJoinLines(root, sourceText, start, eol, indentUnit) : [],
        format: rewrite && (line.includes('.format') || line.includes('%')) ? planConvertFString(root, sourceText, start) : null,
        method: quickFix && /\bself\s*\./.test(line) ? planCreateMethodFromUsage(root, sourceText, start, indentUnit, eol) : null,
      };
    });
    if (!plans || document.version !== version || token?.isCancellationRequested) {
      return undefined;
    }

    const actions: vscode.CodeAction[] = [];
    for (const plan of [plans.introduce && { ...plans.introduce, title: 'Introduce variable' }, plans.extractMethod]) {
      if (!plan) continue;
      const action = new vscode.CodeAction(plan.title, vscode.CodeActionKind.RefactorExtract);
      const snippet = vscode.SnippetTextEdit.replace(
        new vscode.Range(document.positionAt(plan.start), document.positionAt(plan.end)),
        new vscode.SnippetString(plan.text),
      );
      snippet.keepWhitespace = true;
      action.edit = new vscode.WorkspaceEdit();
      action.edit.set(document.uri, [snippet]);
      actions.push(action);
    }

    const textPlans = [
      ...plans.docstrings.map((plan) => ({ plan, kind: vscode.CodeActionKind.QuickFix })),
      ...plans.constructs.map((plan) => ({ plan, kind: vscode.CodeActionKind.RefactorRewrite })),
      ...plans.methodKinds.map((plan) => ({ plan, kind: vscode.CodeActionKind.RefactorRewrite })),
      ...plans.declarations.map((plan) => ({ plan, kind: vscode.CodeActionKind.RefactorRewrite })),
      ...plans.lines.map((plan) => ({ plan, kind: vscode.CodeActionKind.RefactorRewrite })),
    ];
    for (const { plan: { title, start: from, end: to, text }, kind } of textPlans) {
      const action = new vscode.CodeAction(title, kind);
      action.edit = new vscode.WorkspaceEdit();
      action.edit.replace(document.uri, new vscode.Range(document.positionAt(from), document.positionAt(to)), text);
      actions.push(action);
    }

    for (const plan of plans.surround) {
      const action = new vscode.CodeAction(plan.title, vscode.CodeActionKind.RefactorRewrite);
      action.edit = new vscode.WorkspaceEdit();
      action.edit.set(document.uri, [
        vscode.SnippetTextEdit.replace(
          new vscode.Range(document.positionAt(plan.start), document.positionAt(plan.end)),
          new vscode.SnippetString(plan.text),
        ),
      ]);
      actions.push(action);
    }

    for (const [title, plan, kind] of [
      ['Unwrap if block', plans.unwrap, vscode.CodeActionKind.RefactorRewrite],
      ['Invert if', plans.invert, vscode.CodeActionKind.RefactorRewrite],
      ['Convert to f-string', plans.format, vscode.CodeActionKind.RefactorRewrite],
      [`Create method '${plans.method?.name}'`, plans.method, vscode.CodeActionKind.QuickFix],
    ] as const) {
      if (!plan) continue;
      const action = new vscode.CodeAction(title, kind);
      action.edit = new vscode.WorkspaceEdit();
      action.edit.replace(document.uri, new vscode.Range(document.positionAt(plan.start), document.positionAt(plan.end)), plan.text);
      actions.push(action);
    }

    // 1. __init__ parameter -> self.param = param auto-assignment
    const initPlan = plans.init;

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
        const documentEnd = document.positionAt(sourceText.length);
        if (initPlan.insertRow > documentEnd.line) {
          edit.insert(document.uri, documentEnd, `${eol}${assignLines}`);
        } else {
          edit.insert(document.uri, new vscode.Position(initPlan.insertRow, 0), `${assignLines}${eol}`);
        }
      }

      action.edit = edit;
      action.isPreferred = true;
      actions.push(action);
    }

    // 2. Cycle string quotes ('...' <-> "..." <-> """...""")
    const strInfo = plans.string;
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
