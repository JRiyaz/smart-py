import { afterAll } from 'vitest';
import type { Node } from 'web-tree-sitter';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

export async function withAst<T>(source: string, run: (root: Node) => T): Promise<T> {
  const tree = await engine.parseTransient(source);
  if (!tree) throw new Error('Failed to parse test input');
  try {
    return run(tree.rootNode);
  } finally {
    tree.delete();
  }
}
