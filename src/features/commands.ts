import * as vscode from 'vscode';
import { findStringNodeAtOffset } from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import { detectIndentUnit, getLineIndentation } from '../core/text-utils.js';

const COMPOUND_HEADER_RE =
  /^\s*(?:(?:async\s+)?(?:def|for|with)\b|(?:if|elif|else|while|class|try|except|finally|match|case)\b)/;

const MATCHING_CLOSE: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
};

const CLOSING_DELIMITERS = new Set<string>([')', ']', '}']);

export interface CompleteStatementPlan {
  readonly updatedCurrentLine: string;
  readonly nextLineIndent: string;
}

/**
 * Splits a Python physical line into code part vs trailing `# comment` (respecting string literals)
 * and computes unclosed bracket stack on the code part.
 */
function analyzePythonLineCode(lineText: string): {
  readonly codePart: string;
  readonly commentPart: string;
  readonly missingClosers: string;
} {
  const stack: string[] = [];
  let inQuote: "'" | '"' | null = null;
  let escaped = false;
  let commentIndex = -1;

  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i]!;
    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      inQuote = ch;
      continue;
    }

    if (ch === '#') {
      commentIndex = i;
      break;
    }

    const closer = MATCHING_CLOSE[ch];
    if (closer) {
      stack.push(closer);
    } else if (CLOSING_DELIMITERS.has(ch) && stack.at(-1) === ch) {
      stack.pop();
    }
  }

  const codePart = commentIndex >= 0 ? lineText.slice(0, commentIndex) : lineText;
  const commentPart = commentIndex >= 0 ? lineText.slice(commentIndex) : '';
  const missingClosers = [...stack].reverse().join('');

  return { codePart, commentPart, missingClosers };
}

export function planCompleteStatement(
  sourceText: string,
  row: number,
): CompleteStatementPlan {
  const lines = sourceText.split(/\r?\n/);
  const currentLine = lines[row] ?? '';
  const baseIndent = getLineIndentation(currentLine);
  const indentUnit = detectIndentUnit(sourceText);

  const { codePart, commentPart, missingClosers } = analyzePythonLineCode(currentLine);
  const trimmedRightCode = codePart.trimEnd();

  let completedCode = `${trimmedRightCode}${missingClosers}`;
  const isCompoundHeader = COMPOUND_HEADER_RE.test(completedCode);

  if (isCompoundHeader && !completedCode.endsWith(':')) {
    completedCode = `${completedCode}:`;
  }

  const trailingSpacing = commentPart
    ? codePart.slice(trimmedRightCode.length) || '  '
    : '';
  const updatedCurrentLine = `${completedCode}${trailingSpacing}${commentPart}`;
  const opensBlock = completedCode.trimEnd().endsWith(':');
  const nextLineIndent = opensBlock ? `${baseIndent}${indentUnit}` : baseIndent;

  return {
    updatedCurrentLine,
    nextLineIndent,
  };
}

export interface StringSplitPlan {
  readonly startRow: number;
  readonly startColumn: number;
  readonly endRow: number;
  readonly endColumn: number;
  readonly replacement: string;
  readonly cursorRowOffset: number;
  readonly cursorColumn: number;
}

export async function planSplitStringAtOffset(
  engine: PythonAstEngine,
  sourceText: string,
  offset: number,
  eol = '\n',
): Promise<StringSplitPlan | null> {
  const tree = await engine.parseTransient(sourceText);
  if (!tree) {
    return null;
  }

  try {
    const strInfo = findStringNodeAtOffset(tree.rootNode, offset);
    if (!strInfo || strInfo.quote.length !== 1) {
      return null;
    }

    const headerLen = strInfo.prefix.length + strInfo.quote.length;
    const contentStartOffset = strInfo.startIndex + headerLen;
    const contentEndOffset = strInfo.endIndex - strInfo.quote.length;

    if (offset < contentStartOffset || offset > contentEndOffset) {
      return null;
    }

    const relSplit = offset - contentStartOffset;
    const leftBody = strInfo.contentText.slice(0, relSplit);
    const rightBody = strInfo.contentText.slice(relSplit);

    const lines = sourceText.split(/\r?\n/);
    const lineText = lines[strInfo.startPosition.row] ?? '';
    const baseIndent = getLineIndentation(lineText);
    const indentUnit = detectIndentUnit(sourceText);

    // Check if string is already inside parentheses/brackets so implicit concatenation needs no outer parens
    let ancestor = tree.rootNode.descendantForIndex(strInfo.startIndex)?.parent ?? null;
    let insideParens = false;
    while (ancestor) {
      if (
        ancestor.type === 'argument_list' ||
        ancestor.type === 'parenthesized_expression' ||
        ancestor.type === 'list' ||
        ancestor.type === 'tuple' ||
        ancestor.type === 'dictionary'
      ) {
        insideParens = true;
        break;
      }
      ancestor = ancestor.parent;
    }

    const nextIndent = `${baseIndent}${indentUnit}`;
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
  } finally {
    tree.delete();
  }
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
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const offset = document.offsetAt(selection.active);
      const plan = await planSplitStringAtOffset(engine, document.getText(), offset, eol);
      if (!plan) {
        return;
      }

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
    },
  );

  return [completeStmtDisposable, splitStringDisposable];
}
