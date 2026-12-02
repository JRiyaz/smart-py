import type { Node } from 'web-tree-sitter';
import { ancestor, hasMultilineString, lineEnd, type OffsetEdit } from './refactor-utils.js';

export function planUnwrapBlock(root: Node, source: string, offset: number, eol: string): OffsetEdit | null {
  const statement = ancestor(root.descendantForIndex(offset), 'if_statement');
  if (!statement || statement.hasError || statement.childForFieldName('alternative')) return null;
  const body = statement.childForFieldName('consequence');
  if (!body?.firstNamedChild || hasMultilineString(body)) return null;
  const colon = statement.children.find((child) => child?.type === ':');
  if (!colon || statement.namedChildren.some((child) => child?.type === 'comment')) return null;
  if (colon.startPosition.row > statement.startPosition.row &&
    source.slice(statement.startIndex, colon.endIndex).includes('#')) return null;

  const start = statement.startIndex - statement.startPosition.column;
  const indent = source.slice(start, statement.startIndex);
  const end = lineEnd(source, body.endIndex);
  if (colon.startPosition.row === body.startPosition.row) {
    return { start, end, text: `${indent}${source.slice(body.startIndex, end)}` };
  }
  const headerEnd = lineEnd(source, colon.endIndex);
  const bodyStart = headerEnd + (source[headerEnd] === '\r' ? 2 : 1);
  const bodyIndent = source.slice(body.startIndex - body.startPosition.column, body.startIndex);
  if (!bodyIndent.startsWith(indent) || bodyIndent === indent) return null;
  const lines = source.slice(bodyStart, end).split(/\r?\n/);
  if (lines.some((line) => line.trim() && !line.startsWith(bodyIndent))) return null;
  return {
    start, end,
    text: lines.map((line) => line.startsWith(bodyIndent) ? indent + line.slice(bodyIndent.length) : line).join(eol),
  };
}
