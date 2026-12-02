import { expect, it } from 'vitest';
import { planUnwrapBlock } from '../../src/core/unwrap-block.js';
import { withAst } from '../helpers/ast.js';

it('unwraps simple suites and declines branches or comments on the removed header', async () => {
  const source = 'def f():\n    if condition:\n        work()  # preserve\n        finish()\n    untouched()';
  const plan = await withAst(source, (root) => planUnwrapBlock(root, source, source.indexOf('work'), '\n'));
  expect(plan?.text).toBe('    work()  # preserve\n    finish()');
  expect(source.slice(plan?.end)).toBe('\n    untouched()');
  for (const rejected of ['if x: a()\nelse: b()', 'if x:  # reason\n    a()', 'if (\n    x  # why\n):\n    a()']) {
    expect(await withAst(rejected, (root) => planUnwrapBlock(root, rejected, 1, '\n'))).toBeNull();
  }
});

it.each([
  ['if x: a(); b() # note', '\n', 'a(); b() # note'],
  ['if x:\r\n\twork()\r\n\r\n\tfinish()', '\r\n', 'work()\r\n\r\nfinish()'],
  ['if x:\n    text = """hello\n    world"""', '\n', null],
  ['if x:\n    call(\nvalue)', '\n', null],
  ['if x:\n    # body not yet typed', '\n', null],
])('handles inline, CRLF, and indentation-sensitive suites in %j', async (source, eol, expected) => {
  const plan = await withAst(source, (root) => planUnwrapBlock(root, source, 1, eol));
  expect(plan?.text ?? null).toBe(expected);
});

it('does not unwrap a nested suite whose raw indentation crosses a form feed', async () => {
  const source = 'if x:\n    if y:\n\f        run()';
  const plan = await withAst(source, (root) => planUnwrapBlock(root, source, source.indexOf('if y') + 1, '\n'));
  expect(plan).toBeNull();
});
