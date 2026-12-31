import type { Node } from 'web-tree-sitter';

export interface OffsetEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export function ancestor(node: Node | null, type: string): Node | null {
  for (let current = node; current; current = current.parent) {
    if (current.type === type) return current;
  }
  return null;
}

export function lineEnd(source: string, offset: number): number {
  const lf = source.indexOf('\n', offset);
  return lf < 0 ? source.length : source[lf - 1] === '\r' ? lf - 1 : lf;
}

export function hasMultilineString(node: Node): boolean {
  if (node.startPosition.row === node.endPosition.row) return false;
  if (node.type === 'string') return true;
  return node.namedChildren.some((child) => child && hasMultilineString(child));
}

export function lineStart(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1;
}

// The node of the given type whose first token is the first token on the cursor's line.
export function nodeStartingLine(root: Node, source: string, offset: number, type: string): Node | null {
  let first = lineStart(source, offset);
  const end = lineEnd(source, offset);
  while (first < end && /[ \t]/.test(source[first]!)) first++;
  for (let node = root.descendantForIndex(first); node; node = node.parent) {
    if (node.type === type && node.startIndex === first) return node;
  }
  return null;
}
