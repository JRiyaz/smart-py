import { afterAll, expect, it } from 'vitest';
import { findMultilineDocstrings } from '../../src/core/docstring-ranges.js';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

it('finds only triple-quoted document, class, and function docstrings', async () => {
  const source = [
    '# Python cell',
    '"""module',
    'notes"""',
    'value = """not a docstring"""',
    'class Example:',
    "    r'''class docs'''",
    '    @staticmethod',
    '    async def run():',
    '        # implementation note',
    '        """method docs"""',
    '        """not the first statement"""',
    'def plain():',
    '    "not triple quoted"',
    'def formatted():',
    '    f"""not a docstring"""',
    'class NoDocstring:',
    '    pass',
  ].join('\r\n');
  const tree = await engine.parseTransient(source);
  if (!tree) throw new Error('Failed to parse Python test input');
  try {
    expect(findMultilineDocstrings(tree.rootNode).map(({ start, end }) => source.slice(start, end))).toEqual([
      '"""module\r\nnotes"""', "r'''class docs'''", '"""method docs"""',
    ]);
  } finally {
    tree.delete();
  }
});
