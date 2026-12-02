import * as vscode from 'vscode';
import type { Node } from 'web-tree-sitter';
import { findStringNodeAtOffset } from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import { planCompleteStatement } from '../core/statement-utils.js';
import { detectIndentUnit, getLineIndentation } from '../core/text-utils.js';

export interface StringSplitPlan {
  readonly startRow: number;
  readonly startColumn: number;
  readonly endRow: number;
  readonly endColumn: number;
  readonly replacement: string;
  readonly cursorRowOffset: number;
  readonly cursorColumn: number;
}

export interface SplitStringOptions {
  readonly uri?: string;
  readonly version?: number;
  readonly requireContentBeforeCursor?: boolean;
}

export async function planSplitStringAtOffset(
  engine: PythonAstEngine,
  sourceText: string,
  offset: number,
  eol = '\n',
  options?: SplitStringOptions,
): Promise<StringSplitPlan | null> {
  const read = (root: Node) => readStringSplit(root, sourceText, offset, eol, options);
  if (options?.uri !== undefined && options.version !== undefined) {
    return engine.readDocument(options.uri, options.version, sourceText, (tree) => read(tree.rootNode));
  }
  const tree = await engine.parseTransient(sourceText);

  if (!tree) {
    return null;
  }

  try {
    return read(tree.rootNode);
  } finally {
    tree.delete();
  }
}

function readStringSplit(
  root: Node,
  sourceText: string,
  offset: number,
  eol: string,
  options?: SplitStringOptions,
): StringSplitPlan | null {
  // Do not split mid-expression inside an f-string `{...}` interpolation
  let probeNode = root.descendantForIndex(offset);
  while (probeNode) {
    if (
      probeNode.type === 'interpolation' &&
      offset > probeNode.startIndex &&
      offset < probeNode.endIndex
    ) {
      return null;
    }
    probeNode = probeNode.parent;
  }

  const strInfo = findStringNodeAtOffset(root, offset);
  if (
    !strInfo ||
    strInfo.quote.length !== 1 ||
    strInfo.startPosition.row !== strInfo.endPosition.row
  ) {
    return null;
  }

  const headerLen = strInfo.prefix.length + strInfo.quote.length;
  const contentStartOffset = strInfo.startIndex + headerLen;
  const contentEndOffset = strInfo.endIndex - strInfo.quote.length;

  if (options?.requireContentBeforeCursor) {
    if (
      strInfo.contentText.length === 0 ||
      offset <= contentStartOffset ||
      offset > contentEndOffset
    ) {
      return null;
    }
  } else if (offset < contentStartOffset || offset > contentEndOffset) {
    return null;
  }

  const relSplit = offset - contentStartOffset;
  const leftBody = strInfo.contentText.slice(0, relSplit);
  const rightBody = strInfo.contentText.slice(relSplit);

  const lines = sourceText.split(/\r?\n/);
  const lineText = lines[strInfo.startPosition.row] ?? '';
  const baseIndent = getLineIndentation(lineText);
  const indentUnit = detectIndentUnit(sourceText);

  // Check if implicit concatenation needs outer parens.
  let ancestor = root.descendantForIndex(strInfo.startIndex)?.parent ?? null;
  let insideParens = false;
  while (ancestor) {
    if (
      ancestor.type === 'argument_list' ||
      ancestor.type === 'parenthesized_expression' ||
      ancestor.type === 'list' ||
      ancestor.type === 'tuple' ||
      ancestor.type === 'dictionary' ||
      ancestor.type === 'set'
    ) {
      insideParens = true;
      break;
    }
    ancestor = ancestor.parent;
  }

  const beforeStringOnLine = lineText.slice(0, strInfo.startPosition.column).trim();
  const nextIndent =
    insideParens && beforeStringOnLine === '' ? baseIndent : `${baseIndent}${indentUnit}`;
  const part1 = `${strInfo.prefix}${strInfo.quote}${leftBody}${strInfo.quote}`;
  const part2 = `${strInfo.prefix}${strInfo.quote}${rightBody}${strInfo.quote}`;

  const replacement = insideParens
    ? `${part1}${eol}${nextIndent}${part2}`
    : `(${eol}${nextIndent}${part1}${eol}${nextIndent}${part2}${eol}${baseIndent})`;

  const cursorRowOffset = insideParens ? 1 : 2;
  const cursorColumn = nextIndent.length + headerLen;

  return {
    startRow: strInfo.startPosition.row,
    startColumn: strInfo.startPosition.column,
    endRow: strInfo.endPosition.row,
    endColumn: strInfo.endPosition.column,
    replacement,
    cursorRowOffset,
    cursorColumn,
  };
}

async function applyStringSplitPlan(
  editor: vscode.TextEditor,
  plan: StringSplitPlan,
): Promise<boolean> {
  const replaceRange = new vscode.Range(
    new vscode.Position(plan.startRow, plan.startColumn),
    new vscode.Position(plan.endRow, plan.endColumn),
  );

  const applied = await editor.edit((editBuilder) => {
    editBuilder.replace(replaceRange, plan.replacement);
  });

  if (applied) {
    const nextCursor = new vscode.Position(
      plan.startRow + plan.cursorRowOffset,
      plan.cursorColumn,
    );
    editor.selection = new vscode.Selection(nextCursor, nextCursor);
  }
  return applied;
}

export function registerSmartCommands(
  engine: PythonAstEngine = sharedAstEngine,
): vscode.Disposable[] {
  const completeStmtDisposable = vscode.commands.registerCommand(
    'pycharmLite.completeStatement',
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'python') {
        return;
      }

      try {
        await vscode.commands.executeCommand('hideSuggestWidget');
      } catch {
        // Ignore when suggest widget command is unavailable in headless/test hosts
      }

      const { document, selection } = editor;
      const lineIndex = selection.active.line;
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const plan = planCompleteStatement(document.getText(), lineIndex);
      const currentLine = document.lineAt(lineIndex);

      const applied = await editor.edit((editBuilder) => {
        editBuilder.replace(
          currentLine.range,
          `${plan.updatedCurrentLine}${eol}${plan.nextLineIndent}`,
        );
      });

      if (applied) {
        const targetPos = new vscode.Position(lineIndex + 1, plan.nextLineIndent.length);
        editor.selection = new vscode.Selection(targetPos, targetPos);
      }
    },
  );

  const splitStringDisposable = vscode.commands.registerCommand(
    'pycharmLite.splitStringLine',
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'python') {
        return;
      }

      const { document, selection } = editor;
      const version = document.version;
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const offset = document.offsetAt(selection.active);
      const plan = await planSplitStringAtOffset(engine, document.getText(), offset, eol, {
        uri: document.uri.toString(),
        version,
      });
      if (!plan || document.version !== version) {
        return;
      }

      await applyStringSplitPlan(editor, plan);
    },
  );

  const onEnterDisposable = vscode.commands.registerCommand(
    'pycharmLite.onEnterKey',
    async () => {
      const fallbackEnter = async (): Promise<void> => {
        await vscode.commands.executeCommand('default:type', { text: '\n' });
      };

      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'python') {
        await fallbackEnter();
        return;
      }

      const selections = editor.selections ?? [editor.selection];
      if (selections.length !== 1 || !editor.selection.isEmpty) {
        await fallbackEnter();
        return;
      }

      const pos = editor.selection.active;
      const lineText = editor.document.lineAt(pos.line).text;
      // Fast synchronous exit (<0.01ms) when cursor cannot be inside a single-line string literal
      if (pos.character <= 0 || pos.character >= lineText.length) {
        await fallbackEnter();
        return;
      }

      const leftSlice = lineText.slice(0, pos.character);
      const rightSlice = lineText.slice(pos.character);
      const hasSingleQuotePair = leftSlice.includes("'") && rightSlice.includes("'");
      const hasDoubleQuotePair = leftSlice.includes('"') && rightSlice.includes('"');
      if (!hasSingleQuotePair && !hasDoubleQuotePair) {
        await fallbackEnter();
        return;
      }

      const config = vscode.workspace.getConfiguration('pycharmLite', editor.document.uri);
      if (!config.get<boolean>('enableSmartStringSplit', true)) {
        await fallbackEnter();
        return;
      }

      const { document } = editor;
      const version = document.version;
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const offset = document.offsetAt(pos);
      const plan = await planSplitStringAtOffset(engine, document.getText(), offset, eol, {
        uri: document.uri.toString(),
        version,
        requireContentBeforeCursor: true,
      });

      if (document.version !== version) return;
      if (!plan) {
        await fallbackEnter();
        return;
      }

      await applyStringSplitPlan(editor, plan);
    },
  );

  return [completeStmtDisposable, splitStringDisposable, onEnterDisposable];
}
