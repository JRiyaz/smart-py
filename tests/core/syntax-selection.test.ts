import { expect, it } from 'vitest';
import { findSyntaxSibling } from '../../src/core/syntax-selection.js';
import { withAst } from '../helpers/ast.js';

it('preserves the selection when it spans siblings or the cursor is at document end', async () => {
  const source = 'first()\nsecond()';
  await withAst(source, (root) => {
    expect(findSyntaxSibling(root, 0, source.length, 'next')).toBeNull();
    expect(findSyntaxSibling(root, source.length, source.length, 'previous')).toBeNull();
  });
});

it('selects adjacent arguments in both directions without wrapping to other statements', async () => {
  const source = 'send(first + 1,  # note\n     second, retries=3)\nother()';
  await withAst(source, (root) => {
    const first = source.indexOf('first');
    const second = source.indexOf('second');
    const last = source.indexOf('retries');
    expect(findSyntaxSibling(root, first + 2, first + 2, 'next')).toEqual({ start: second, end: second + 6 });
    expect(findSyntaxSibling(root, last, last + 9, 'previous')).toEqual({ start: second, end: second + 6 });
    expect(findSyntaxSibling(root, last, last + 9, 'next')).toBeNull();
  });
});
