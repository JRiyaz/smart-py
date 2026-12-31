import type { Node } from 'web-tree-sitter';
import { collectKnownIdentifiers } from './ast-utils.js';
import type { OffsetEdit } from './refactor-utils.js';
import { escapeSnippetPlaceholder, inferVariableName } from './text-utils.js';

const EXPRESSIONS = new Set([
  'identifier', 'integer', 'float', 'true', 'false', 'none', 'string', 'concatenated_string',
  'call', 'attribute', 'subscript', 'list', 'tuple', 'dictionary', 'set', 'parenthesized_expression',
  'unary_operator', 'not_operator', 'binary_operator', 'comparison_operator', 'boolean_operator',
  'conditional_expression', 'await',
]);

const FIRST_EVALUATED_CHILD = new Set([
  'parenthesized_expression', 'unary_operator', 'not_operator', 'binary_operator',
  'comparison_operator', 'boolean_operator', 'await',
]);

function findStatement(expression: Node): Node | null {
  for (let node = expression; node.parent;) {
    const parent = node.parent;
    switch (parent.type) {
      case 'assignment':
        return parent.childForFieldName('right')?.id === node.id &&
          parent.childForFieldName('left')?.type === 'identifier' && !parent.childForFieldName('type') &&
          parent.parent?.type === 'expression_statement' ? parent.parent : null;
      case 'return_statement':
        return parent.firstNamedChild?.id === node.id ? parent : null;
      case 'if_statement':
        return parent.childForFieldName('condition')?.id === node.id ? parent : null;
      case 'expression_statement':
        return node.id !== expression.id && parent.firstNamedChild?.id === node.id ? parent : null;
    }

    // Only climb through positions evaluated unconditionally before their siblings.
    const first = parent.type === 'call' ? parent.childForFieldName('function')
      : parent.type === 'subscript' ? parent.childForFieldName('value')
        : parent.type === 'attribute' ? parent.childForFieldName('object')
          : FIRST_EVALUATED_CHILD.has(parent.type) ? parent.firstNamedChild : null;
    if (first?.id !== node.id) return null;
    node = parent;
  }
  return null;
}

function isLocalStatement(statement: Node): boolean {
  if (statement.parent?.type !== 'block' && statement.parent?.type !== 'module') return false;
  for (let owner: Node | null = statement.parent; owner; owner = owner.parent) {
    if (owner.type === 'function_definition' || owner.type === 'module') return true;
    if (owner.type === 'class_definition') return false;
  }
  return false;
}

function insertionLine(root: Node, source: string, lineStart: number, indent: string): number {
  while (lineStart > 0) {
    const previousLine = source.lastIndexOf('\n', lineStart - 2) + 1;
    const commentStart = previousLine + indent.length;
    if (commentStart >= lineStart || !source.startsWith(`${indent}#`, previousLine)) break;
    const comment = root.descendantForIndex(commentStart);
    if (comment?.type !== 'comment' || comment.startIndex !== commentStart ||
      (comment.startPosition.row < 2 && /^#(?:!|.*coding[:=])/.test(comment.text))) break;
    lineStart = previousLine;
  }
  return lineStart;
}

export function planIntroduceVariable(
  root: Node, source: string, start: number, end: number, eol: string,
): OffsetEdit | null {
  const selection = source.slice(start, end);
  const selected = selection.trim();
  if (!selected || /[\r\n]/.test(selected)) return null;
  const from = start + selection.length - selection.trimStart().length;
  const to = from + selected.length;

  const expression = root.descendantForIndex(from, to);
  if (!expression || expression.startIndex !== from || expression.endIndex !== to ||
    !EXPRESSIONS.has(expression.type) || expression.hasError) return null;

  const statement = findStatement(expression);
  if (!statement || statement.hasError || !isLocalStatement(statement)) return null;
  const statementLine = statement.startIndex - statement.startPosition.column;
  const indent = source.slice(statementLine, statement.startIndex);
  if (!/^[ \t]*$/.test(indent)) return null;

  const names = collectKnownIdentifiers(root);
  const base = inferVariableName(selected);
  let name = base;
  for (let suffix = 2; names.has(name); suffix++) name = `${base}_${suffix}`;
  const insertAt = insertionLine(root, source, statementLine, indent);
  const prefix = escapeSnippetPlaceholder(source.slice(insertAt, from));
  return {
    start: insertAt, end: to,
    text: `${indent}\${1:${name}} = ${escapeSnippetPlaceholder(selected)}${eol}${prefix}$1$0`,
  };
}
