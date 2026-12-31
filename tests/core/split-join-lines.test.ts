import { describe, expect, it } from 'vitest';
import { planSplitJoinLines } from '../../src/core/split-join-lines.js';
import { withAst } from '../helpers/ast.js';

async function convert(marked: string, title: string, eol = '\n'): Promise<string | null> {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  return withAst(source, (root) => {
    const edit = planSplitJoinLines(root, source, offset, eol, '    ').find((candidate) => candidate.title === title);
    return edit ? source.slice(0, edit.start) + edit.text + source.slice(edit.end) : null;
  });
}

const split = 'Split into one item per line';
const join = 'Join items onto one line';

describe('split into one item per line', () => {
  it('lays out calls, collections and parameters with trailing commas', async () => {
    expect(await convert('print(|a, b=2, *c)', split)).toBe('print(\n    a,\n    b=2,\n    *c,\n)');
    expect(await convert('x = [1, |2]', split)).toBe('x = [\n    1,\n    2,\n]');
    expect(await convert('x = {"a": 1, |**b}', split)).toBe('x = {\n    "a": 1,\n    **b,\n}');
    expect(await convert('x = {1, |2}', split)).toBe('x = {\n    1,\n    2,\n}');
    expect(await convert('x = (1, |2)', split)).toBe('x = (\n    1,\n    2,\n)');
    expect(await convert('def f(self, |x: int = 1, *, y):\n    pass', split)).toBe('def f(\n    self,\n    x: int = 1,\n    *,\n    y,\n):\n    pass');
  });

  it('keeps the indentation and trailing text of the line', async () => {
    expect(await convert('def g():\n    return make(|a, b).run()', split)).toBe('def g():\n    return make(\n        a,\n        b,\n    ).run()');
    expect(await convert('f(a, |b,)', split, '\r\n')).toBe('f(\r\n    a,\r\n    b,\r\n)');
    expect(await convert('f(a, |b)  # note', split)).toBe('f(\n    a,\n    b,\n)  # note');
  });

  it('splits the innermost list that has at least two items', async () => {
    expect(await convert('f(g(|1), 2)', split)).toBe('f(\n    g(1),\n    2,\n)');
    expect(await convert('f(g(1, |2), 3)', split)).toBe('f(g(\n    1,\n    2,\n), 3)');
  });

  it.each([
    ['one item', 'f(|a)'],
    ['no items', 'f(|)'],
    ['a sole generator', 'f(|x for x in y)'],
    ['already multiline', 'f(a,\n  |b)'],
    ['a subscript', 'x[|a, b]'],
    ['an unparenthesised tuple', 'x = |a, b'],
    ['a comprehension', 'x = [|a for a in b]'],
    ['outside the brackets', '|f(a, b)'],
    ['a syntax error', 'f(a, |b c)'],
  ])('is not offered for %s', async (_name, source) => {
    expect(await convert(source, split)).toBeNull();
  });
});

describe('join items onto one line', () => {
  it('collapses multi-line brackets and drops the trailing comma', async () => {
    expect(await convert('print(\n    a,\n    |b=2,\n)\nafter()', join)).toBe('print(a, b=2)\nafter()');
    expect(await convert('def f(\n    self,\n    |x: int,\n):\n    pass', join)).toBe('def f(self, x: int):\n    pass');
    expect(await convert('x = {\n    "a": 1,\n    |"b": 2\n}', join)).toBe('x = {"a": 1, "b": 2}');
    expect(await convert('x = [\r\n    1,\r\n    |2,\r\n]', join, '\r\n')).toBe('x = [1, 2]');
  });

  it('keeps the comma of a one-element tuple', async () => {
    expect(await convert('x = (\n    |1,\n)', join)).toBe('x = (1,)');
    expect(await convert('x = [\n    |1,\n]', join)).toBe('x = [1]');
  });

  it('collapses the innermost multi-line bracket that qualifies', async () => {
    expect(await convert('f(\n    g(\n        |1,\n        2,\n    ),\n)', join)).toBe('f(\n    g(1, 2),\n)');
    expect(await convert('f(\n    g(\n        1,\n    ),\n    |2,\n)', join)).toBeNull();
  });

  it.each([
    ['one line', 'f(|a, b)'],
    ['empty', 'f(\n    |\n)'],
    ['a comment', 'f(\n    a,  # why\n    |b,\n)'],
    ['a sole generator', 'f(\n    |x for x in y\n)'],
    ['a multiline item', 'f(\n    |"""a\nb""",\n)'],
  ])('is not offered for %s', async (_name, source) => {
    expect(await convert(source, join)).toBeNull();
  });
});
