import { expect, it } from 'vitest';
import { planSurroundWith } from '../../src/core/surround-with.js';
import { withAst } from '../helpers/ast.js';

it('surrounds complete sibling statements with editable snippets and retains comments and CRLF', async () => {
  const source = 'def f():\r\n    first()  # note\r\n    second()\r\n    untouched()';
  const plans = await withAst(source, (root) => planSurroundWith(
    root, source, source.indexOf('first'), source.indexOf('    untouched'), '    ', '\r\n',
  ));
  expect(plans.map((plan) => plan.title)).toEqual([
    'Surround with if', 'Surround with try/except', 'Surround with context manager',
  ]);
  expect(plans[1]?.text).toBe('    try:\r\n        first()  # note\r\n        second()\r\n    except ${1:Exception}:\r\n        ${2:raise}$0');
  expect(source.slice(plans[0]?.end)).toBe('\r\n    untouched()');
});

it('skips partial statements and selections that would change a multiline string', async () => {
  const source = 'one()\ntext = """hello\n    world"""\n';
  await withAst(source, (root) => {
    expect(planSurroundWith(root, source, 0, 3, '    ', '\n')).toEqual([]);
    expect(planSurroundWith(root, source, 0, source.length, '    ', '\n')).toEqual([]);
  });
});

it.each([
  [' \n ', ' \n '],
  ['# comment\nwork()', '# comment'],
  ['def f(): work()', 'work()'],
  ['"""module documentation"""\nwork()', '"""module documentation"""'],
  ['work(); more()', 'work()'],
  ['work();', 'work();'],
  ['work() # trailing note', 'work() # trailing'],
  ['from __future__ import annotations', 'from __future__ import annotations'],
])('declines unsafe selections in %j', async (source, selection) => {
  const start = source.indexOf(selection);
  expect(await withAst(source, (root) =>
    planSurroundWith(root, source, start, start + selection.length, '    ', '\n'))).toEqual([]);
});

it('preserves blank lines and allows a string expression after the docstring', async () => {
  const source = '"""docs"""\n"an expression"\n\nwork()';
  const plans = await withAst(source, (root) =>
    planSurroundWith(root, source, source.indexOf('"an expression"'), source.length, '    ', '\n'));
  expect(plans[0]?.text).toBe('if ${1:condition}:\n    "an expression"\n\n    work()$0');
});
