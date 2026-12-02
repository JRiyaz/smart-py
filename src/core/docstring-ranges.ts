import type { Node } from 'web-tree-sitter';

const TRIPLE_QUOTED = /^[ru]?(?:'''|""")/i;

export function findMultilineDocstrings(root: Node): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const cursor = root.walk();
  try {
    do {
      const owner = cursor.currentNode;
      const body = owner.type === 'module' ? owner
        : owner.type === 'class_definition' || owner.type === 'function_definition'
          ? owner.childForFieldName('body') : null;
      if (body) {
        let statement = body.firstNamedChild;
        while (statement?.type === 'comment') statement = statement.nextNamedSibling;
        const literal = statement?.type === 'expression_statement' ? statement.firstNamedChild : null;
        if (literal?.type === 'string' && !literal.hasError && TRIPLE_QUOTED.test(literal.firstChild?.text ?? '')) {
          ranges.push({ start: literal.startIndex, end: literal.endIndex });
        }
      }

      if (owner.type !== 'string' && cursor.gotoFirstChild()) continue;
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return ranges;
      }
    } while (true);
  } finally {
    cursor.delete();
  }
}
