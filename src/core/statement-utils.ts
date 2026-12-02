import { detectIndentUnit, getLineIndentation } from './text-utils.js';

const HEADER_RE =
  /^\s*(?:(?:async\s+)?(?:def|for|with)\b|(?:if|elif|else|while|class|try|except|finally)\b)/;
const SOFT_HEADER_RE = /^\s*(?:match|case)[\t ]+(?![\t #=.,:;)\]}<>!/%&|^]|\b(?:is|in|and|or)\b)\S/;
const MATCHING_CLOSE: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

export interface CompleteStatementPlan {
  readonly updatedCurrentLine: string;
  readonly nextLineIndent: string;
}

export function planCompleteStatement(sourceText: string, row: number): CompleteStatementPlan {
  const lines = sourceText.split(/\r?\n/);
  const currentLine = lines[row] ?? '';
  const currentIndent = getLineIndentation(currentLine);
  const stack: string[] = [];
  let quote = '';
  let startRow = 0;
  let colon: { row: number; column: number } | undefined;
  let commentIndex = -1;
  let hasAssignment = false;
  let pendingLambdas = 0;

  for (let r = 0; r <= row; r++) {
    const line = lines[r] ?? '';
    if (!quote && (
      stack.length === 0 ||
      (getLineIndentation(line).length <= getLineIndentation(lines[startRow] ?? '').length &&
        (HEADER_RE.test(line) || line.trimStart().startsWith('@')))
    )) {
      startRow = r;
      stack.length = 0;
      colon = undefined;
      pendingLambdas = 0;
      hasAssignment = false;
    }

    commentIndex = -1;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (line.startsWith(quote, i)) {
          i += quote.length - 1;
          quote = '';
        }
        continue;
      }

      if (ch === '#') {
        commentIndex = i;
        break;
      }
      if (ch === "'" || ch === '"') {
        quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
      } else if (Object.hasOwn(MATCHING_CLOSE, ch)) {
        stack.push(MATCHING_CLOSE[ch]!);
      } else if (stack.at(-1) === ch) {
        stack.pop();
      } else if (!stack.length) {
        if (ch === 'l' && line.startsWith('lambda', i) &&
          !/\w/.test(line[i - 1] ?? '') && !/\w/.test(line[i + 6] ?? '')) {
          pendingLambdas++;
        } else if (ch === ':' && line[i + 1] !== '=') {
          if (pendingLambdas > 0) pendingLambdas--;
          else colon ??= { row: r, column: i };
        } else if (ch === '=' && line[i + 1] !== '=' && !/[=!:<>]/.test(line[i - 1] ?? '')) {
          hasAssignment = true;
        }
      }
    }
    if (r < row && quote.length === 1 && !escaped) quote = '';
  }

  if (quote.length === 3) {
    return { updatedCurrentLine: currentLine, nextLineIndent: currentIndent };
  }

  const startLine = lines[startRow] ?? '';
  const isHeader = HEADER_RE.test(startLine) || (SOFT_HEADER_RE.test(startLine) && !hasAssignment);
  const code = commentIndex < 0 ? currentLine : currentLine.slice(0, commentIndex);
  const trimmed = code.trimEnd();
  const comment = commentIndex < 0 ? '' : currentLine.slice(commentIndex);
  const closers = stack.reverse().join('');
  const appendColon = isHeader && !colon;
  const opensBlock = appendColon ||
    (isHeader && colon?.row === row && colon.column === trimmed.length - 1 && !closers && !quote);
  const baseIndent = getLineIndentation(startLine);
  if (!trimmed) {
    return { updatedCurrentLine: currentLine, nextLineIndent: currentIndent };
  }
  const spacing = comment ? code.slice(trimmed.length) || '  ' : '';

  return {
    updatedCurrentLine: `${trimmed}${quote}${closers}${appendColon ? ':' : ''}${spacing}${comment}`,
    nextLineIndent: opensBlock ? `${baseIndent}${detectIndentUnit(sourceText)}` : baseIndent,
  };
}
