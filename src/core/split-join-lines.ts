import type { Node } from 'web-tree-sitter';
import { lineStart, type OffsetEdit } from './refactor-utils.js';

export interface LineEdit extends OffsetEdit {
  readonly title: string;
}

const BRACKETED = new Set(['argument_list', 'parameters', 'list', 'tuple', 'set', 'dictionary']);

function isSingleLine(node: Node): boolean {
  return node.startPosition.row === node.endPosition.row;
}

// Items of a bracketed construct, or null when it cannot be re-laid out safely.
function itemsOf(node: Node): Node[] | null {
  const items = node.namedChildren.filter((child): child is Node => child !== null);
  const soleGenerator = items.length === 1 && items[0]!.type === 'generator_expression';
  return soleGenerator || node.hasError || node.descendantsOfType('comment').length > 0 ? null : items;
}

function bracketsAround(root: Node, offset: number): Node[] {
  const found: Node[] = [];
  for (let node = root.descendantForIndex(offset); node; node = node.parent) {
    if (BRACKETED.has(node.type) && offset > node.startIndex && offset < node.endIndex) found.push(node);
  }
  return found;
}

function split(source: string, node: Node, eol: string, indentUnit: string): LineEdit | null {
  const items = isSingleLine(node) ? itemsOf(node) : null;
  if (!items || items.length < 2) return null;

  const lineIndent = /^[ \t]*/.exec(source.slice(lineStart(source, node.startIndex)))![0];
  const body = items.map((item) => `${lineIndent}${indentUnit}${source.slice(item.startIndex, item.endIndex)},`).join(eol);
  return {
    title: 'Split into one item per line',
    start: node.startIndex,
    end: node.endIndex,
    text: `${source[node.startIndex]}${eol}${body}${eol}${lineIndent}${source[node.endIndex - 1]}`,
  };
}

function join(source: string, node: Node): LineEdit | null {
  const items = isSingleLine(node) ? null : itemsOf(node);
  if (!items || items.length === 0 || !items.every(isSingleLine)) return null;

  const lone = node.type === 'tuple' && items.length === 1 ? ',' : '';
  const body = items.map((item) => source.slice(item.startIndex, item.endIndex)).join(', ');
  return {
    title: 'Join items onto one line',
    start: node.startIndex,
    end: node.endIndex,
    text: `${source[node.startIndex]}${body}${lone}${source[node.endIndex - 1]}`,
  };
}

// Lays the innermost bracketed list under the cursor out one item per line, or collapses it back onto one line.
export function planSplitJoinLines(root: Node, source: string, offset: number, eol: string, indentUnit: string): LineEdit[] {
  const brackets = bracketsAround(root, offset);
  const splitEdit = brackets.map((node) => split(source, node, eol, indentUnit)).find((edit) => edit !== null);
  const joinEdit = brackets.map((node) => join(source, node)).find((edit) => edit !== null);
  return [splitEdit, joinEdit].filter((edit): edit is LineEdit => edit != null);
}
