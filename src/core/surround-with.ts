import type { Node } from 'web-tree-sitter';
import { hasMultilineString, lineEnd, type OffsetEdit } from './refactor-utils.js';
import { escapeSnippetPlaceholder } from './text-utils.js';

const TEMPLATES = [
  { title: 'Surround with if', header: 'if ${1:condition}:', footer: '' },
  { title: 'Surround with try/except', header: 'try:', footer: 'except ${1:Exception}:\n\t${2:raise}' },
  { title: 'Surround with context manager', header: 'with ${1:context_manager} as ${2:resource}:', footer: '' },
] as const;

export function planSurroundWith(
  root: Node, source: string, start: number, end: number, indentUnit: string, eol: string,
): Array<OffsetEdit & { readonly title: string }> {
  const selection = source.slice(start, end);
  const firstText = selection.search(/\S/);
  if (firstText < 0) return [];
  const first = start + firstText;
  const last = start + selection.trimEnd().length;

  let node: Node | null = root.descendantForIndex(first);
  while (node?.parent && node.parent.type !== 'block' && node.parent.type !== 'module') {
    node = node.parent;
  }
  if (!node?.parent || node.startIndex !== first || node.type === 'comment') return [];
  const startOfLine = first - node.startPosition.column;
  const indent = source.slice(startOfLine, first);
  if (!/^[ \t]*$/.test(indent)) return [];
  if (node.type === 'expression_statement' && node.firstNamedChild?.type === 'string' &&
    node.parent.namedChildren.find((child) => child?.type !== 'comment')?.id === node.id) return [];

  let final: Node | null = node;
  while (final && final.startIndex < last) {
    if (final.endIndex > last || final.hasError ||
      final.type === 'future_import_statement' || hasMultilineString(final)) return [];
    if (final.endIndex === last) break;
    final = final.nextNamedSibling;
  }
  if (!final || final.endIndex !== last) return [];

  const endOfLine = lineEnd(source, last);
  const trailing = source.slice(last, endOfLine);
  if (!/^[ \t]*(?:#.*)?$/.test(trailing)) return [];
  const body = source.slice(startOfLine, endOfLine).split(/\r?\n/).map((line) =>
    line.trim() ? `${indentUnit}${line}` : line,
  ).join(eol);

  return TEMPLATES.map(({ title, header, footer }) => ({
    title,
    start: startOfLine,
    end: endOfLine,
    text: `${indent}${header}${eol}${escapeSnippetPlaceholder(body)}${
      footer ? `${eol}${indent}${footer.replace('\n\t', `${eol}${indent}${indentUnit}`)}` : ''
    }$0`,
  }));
}
