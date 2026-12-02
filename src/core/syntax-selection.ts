import type { Node } from 'web-tree-sitter';

const CONTAINERS = new Set([
  'argument_list', 'parameters', 'list', 'tuple', 'set', 'dictionary', 'subscript',
  'expression_list', 'block', 'module',
]);
const SKIP_NODES = new Set(['comment', 'positional_separator', 'keyword_separator']);

export function findSyntaxSibling(
  root: Node, start: number, end: number, direction: 'next' | 'previous',
): { readonly start: number; readonly end: number } | null {
  if (start >= root.endIndex) return null;
  let node: Node | null = root.namedDescendantForIndex(start, end > start ? end - 1 : start);
  while (node?.parent) {
    if (!node.isMissing && !node.hasError && !SKIP_NODES.has(node.type) && CONTAINERS.has(node.parent.type) &&
      node.startIndex <= start && end <= node.endIndex) {
      const step = (sibling: Node) => direction === 'next' ? sibling.nextNamedSibling : sibling.previousNamedSibling;
      let sibling = step(node);
      while (sibling && SKIP_NODES.has(sibling.type)) sibling = step(sibling);
      return sibling && !sibling.hasError && !sibling.isMissing
        ? { start: sibling.startIndex, end: sibling.endIndex } : null;
    }
    node = node.parent;
  }
  return null;
}
