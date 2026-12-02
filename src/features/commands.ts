import * as vscode from 'vscode';
import { findStringNodeAtOffset } from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import { detectIndentUnit, getLineIndentation } from '../core/text-utils.js';

const COMPOUND_HEADER_RE =
  /^\s*(?:(?:async\s+)?(?:def|for|with)\b|(?:if|elif|else|while|class|try|except|finally|match|case)\b)/;

const NEW_BLOCK_RESET_RE =
  /^\s*(?:@|(?:async\s+)?(?:def|for|with)\b|(?:class|if|elif|else|while|try|except|finally|match|case)\b)/;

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

interface OpenDelimiterEntry {
  readonly closer: string;
  readonly row: number;
  readonly indentLen: number;
}

/**
 * Scans up to 20 preceding lines plus `targetRow` to compute unclosed quotes/brackets
 * (including multiline function signatures and calls) while preserving `# comments`.
 */
function analyzeStatementAtRow(
  lines: readonly string[],
  targetRow: number,
): {
  readonly statementStartRow: number;
  readonly codePart: string;
  readonly commentPart: string;
  readonly unclosedQuote: "'" | '"' | null;
  readonly missingClosers: string;
} {
  const stack: OpenDelimiterEntry[] = [];
  const scanStart = Math.max(0, targetRow - 20);

  for (let r = scanStart; r < targetRow; r++) {
    const line = lines[r] ?? '';
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const indentLen = getLineIndentation(line).length;
    if (
      stack.length > 0 &&
      indentLen <= stack[0]!.indentLen &&
      NEW_BLOCK_RESET_RE.test(line)
    ) {
      stack.length = 0;
    }

    let inQuote: "'" | '"' | null = null;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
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
        if (line.slice(i, i + 3) === ch.repeat(3)) {
          break;
        }
        inQuote = ch;
        continue;
      }

      if (ch === '#') {
        break;
      }

      const closer = MATCHING_CLOSE[ch];
      if (closer) {
        stack.push({ closer, row: r, indentLen });
      } else if (CLOSING_DELIMITERS.has(ch) && stack.at(-1)?.closer === ch) {
        stack.pop();
      }
    }
  }

  const currentLine = lines[targetRow] ?? '';
  const currentIndentLen = getLineIndentation(currentLine).length;
  if (
    stack.length > 0 &&
    currentIndentLen <= stack[0]!.indentLen &&
    NEW_BLOCK_RESET_RE.test(currentLine)
  ) {
    stack.length = 0;
  }

  let inQuote: "'" | '"' | null = null;
  let isTripleQuote = false;
  let escaped = false;
  let commentIndex = -1;

  for (let i = 0; i < currentLine.length; i++) {
    const ch = currentLine[i]!;
    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (isTripleQuote) {
        if (currentLine.slice(i, i + 3) === inQuote.repeat(3)) {
          inQuote = null;
          isTripleQuote = false;
          i += 2;
        }
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      inQuote = ch;
      if (currentLine.slice(i, i + 3) === ch.repeat(3)) {
        isTripleQuote = true;
        i += 2;
      }
      continue;
    }

    if (ch === '#') {
      commentIndex = i;
      break;
    }

    const closer = MATCHING_CLOSE[ch];
    if (closer) {
      stack.push({ closer, row: targetRow, indentLen: currentIndentLen });
    } else if (CLOSING_DELIMITERS.has(ch) && stack.at(-1)?.closer === ch) {
      stack.pop();
    }
  }

  const statementStartRow = stack[0]?.row ?? targetRow;
  const codePart = commentIndex >= 0 ? currentLine.slice(0, commentIndex) : currentLine;
  const commentPart = commentIndex >= 0 ? currentLine.slice(commentIndex) : '';
  const unclosedQuote = inQuote && !isTripleQuote ? inQuote : null;
  const missingClosers = [...stack].reverse().map((entry) => entry.closer).join('');

  return {
    statementStartRow,
    codePart,
    commentPart,
    unclosedQuote,
    missingClosers,
  };
}

export function planCompleteStatement(
  sourceText: string,
  row: number,
): CompleteStatementPlan {
  const lines = sourceText.split(/\r?\n/);
  const currentLine = lines[row] ?? '';
  const indentUnit = detectIndentUnit(sourceText);

  const {
    statementStartRow,
    codePart,
    commentPart,
    unclosedQuote,
    missingClosers,
  } = analyzeStatementAtRow(lines, row);

  const statementStartLine = lines[statementStartRow] ?? currentLine;
  const baseIndent = getLineIndentation(statementStartLine);
  const trimmedRightCode = codePart.trimEnd();

  let completedCode = `${trimmedRightCode}${unclosedQuote ?? ''}${missingClosers}`;
  const headerProbe = statementStartRow < row ? statementStartLine : completedCode;
  const isCompoundHeader = COMPOUND_HEADER_RE.test(headerProbe);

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
  const useCache = options?.uri !== undefined && options?.version !== undefined;
  const tree = useCache
    ? await engine.parseDocument(options.uri!, options.version!, sourceText)
    : await engine.parseTransient(sourceText);

  if (!tree) {
    return null;
  }

  try {
    // Do not split mid-expression inside an f-string `{...}` interpolation
    let probeNode = tree.rootNode.descendantForIndex(offset);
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

    const strInfo = findStringNodeAtOffset(tree.rootNode, offset);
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

    // Check if string is already inside parentheses/brackets so implicit concatenation needs no outer parens
    let ancestor = tree.rootNode.descendantForIndex(strInfo.startIndex)?.parent ?? null;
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
  } finally {
    if (!useCache) {
      tree.delete();
    }
  }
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
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const offset = document.offsetAt(selection.active);
      const plan = await planSplitStringAtOffset(engine, document.getText(), offset, eol, {
        uri: document.uri.toString(),
        version: document.version,
      });
      if (!plan) {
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
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const offset = document.offsetAt(pos);
      const plan = await planSplitStringAtOffset(engine, document.getText(), offset, eol, {
        uri: document.uri.toString(),
        version: document.version,
        requireContentBeforeCursor: true,
      });

      if (!plan) {
        await fallbackEnter();
        return;
      }

      await applyStringSplitPlan(editor, plan);
    },
  );

  return [completeStmtDisposable, splitStringDisposable, onEnterDisposable];
}
