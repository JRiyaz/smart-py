import { expect, it } from 'vitest';
import { ancestor, hasMultilineString, lineEnd } from '../../src/core/refactor-utils.js';
import { withAst } from '../helpers/ast.js';

it('finds the enclosing statement and detects multiline string content in its descendants', async () => {
  const source = 'first()\r\nif ready:\r\n    use("""one\r\ntwo""")';
  await withAst(source, (root) => {
    const literal = root.descendantForIndex(source.indexOf('two'));
    const statement = ancestor(literal, 'if_statement');
    expect(statement?.startIndex).toBe(source.indexOf('if'));
    expect(hasMultilineString(statement!)).toBe(true);
    expect(hasMultilineString(root.firstNamedChild!)).toBe(false);
    expect(ancestor(literal, 'function_definition')).toBeNull();
  });
  expect(lineEnd(source, 0)).toBe('first()'.length);
  expect(lineEnd(source, source.indexOf('two'))).toBe(source.length);
});
