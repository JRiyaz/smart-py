import type { Node } from 'web-tree-sitter';
import { ancestor, type OffsetEdit } from './refactor-utils.js';

const ATOMS = new Set([
  'identifier', 'attribute', 'call', 'subscript', 'parenthesized_expression', 'true', 'false', 'none',
  'integer', 'float', 'string', 'list', 'dictionary', 'set', 'tuple',
]);
const UNPARENTHESIZED = new Set([
  'boolean_operator', 'comparison_operator', 'call', 'identifier', 'attribute', 'subscript', 'not_operator',
]);
const OPPOSITE_OPERATORS = new Map([
  ['==', '!='], ['!=', '=='], ['is', 'is not'], ['is not', 'is'], ['in', 'not in'], ['not in', 'in'],
]);

function negate(condition: Node, source: string): string {
  const text = source.slice(condition.startIndex, condition.endIndex);
  if (condition.type === 'not_operator') {
    const argument = condition.childForFieldName('argument')!;
    if (argument.type === 'parenthesized_expression' && argument.startPosition.row === argument.endPosition.row) {
      const inner = argument.namedChild(0);
      if (argument.namedChildCount === 1 && inner && UNPARENTHESIZED.has(inner.type)) {
        return source.slice(inner.startIndex, inner.endIndex);
      }
    }
    return source.slice(argument.startIndex, argument.endIndex);
  }
  if (condition.type === 'comparison_operator' && condition.startPosition.row === condition.endPosition.row) {
    const named = condition.namedChildren.filter((node): node is Node => node !== null);
    const tokens = condition.children.filter((node): node is Node => node !== null && !node.isNamed);
    const first = tokens[0]!;
    const last = tokens.at(-1)!;
    const opposite = named.length === 2
      ? OPPOSITE_OPERATORS.get(source.slice(first.startIndex, last.endIndex).replace(/\s+/g, ' ')) : undefined;
    if (opposite) {
      return `${source.slice(condition.startIndex, first.startIndex)}${opposite}${source.slice(last.endIndex, condition.endIndex)}`;
    }
  }
  return ATOMS.has(condition.type) ? `not ${text}` : `not (${text})`;
}

function indentOf(source: string, node: Node): string {
  return source.slice(node.startIndex - node.startPosition.column, node.startIndex);
}

// Only `if`/`else` pairs are inverted; the condition is negated and the two bodies swap places.
export function planInvertIf(root: Node, source: string, offset: number): OffsetEdit | null {
  for (let statement = ancestor(root.descendantForIndex(offset), 'if_statement'); statement;
    statement = ancestor(statement.parent, 'if_statement')) {
    const condition = statement.childForFieldName('condition');
    const body = statement.childForFieldName('consequence');
    if (!condition || !body || offset > body.startIndex) continue;
    const alternatives = statement.childrenForFieldName('alternative');
    const otherwise = alternatives.length === 1 ? alternatives[0] : null;
    const elseBody = otherwise?.type === 'else_clause' ? otherwise.childForFieldName('body') : null;
    if (!elseBody || statement.hasError || statement.namedChildren.some((child) => child?.type === 'comment')) return null;

    const inline = body.startPosition.row === condition.endPosition.row;
    const elseInline = elseBody.startPosition.row === otherwise!.startPosition.row;
    if (inline !== elseInline || (!inline && indentOf(source, body) !== indentOf(source, elseBody))) return null;
    if (!/^\s*:\s*$/.test(source.slice(condition.endIndex, body.startIndex)) ||
      !/^else\s*:\s*$/.test(source.slice(otherwise!.startIndex, elseBody.startIndex))) return null;

    const ifHeader = source.slice(condition.endIndex, body.startIndex);
    const elseHeader = source.slice(body.endIndex, elseBody.startIndex);
    return {
      start: condition.startIndex,
      end: elseBody.endIndex,
      text: negate(condition, source) + ifHeader + source.slice(elseBody.startIndex, elseBody.endIndex) +
        elseHeader + source.slice(body.startIndex, body.endIndex),
    };
  }
  return null;
}
