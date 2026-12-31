import { describe, expect, it } from 'vitest';
import { planInvertIf } from '../../src/core/invert-if.js';
import { withAst } from '../helpers/ast.js';

async function invert(marked: string): Promise<string | null> {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  return withAst(source, (root) => {
    const edit = planInvertIf(root, source, offset);
    return edit ? source.slice(0, edit.start) + edit.text + source.slice(edit.end) : null;
  });
}

describe('planInvertIf', () => {
  it('negates the condition and swaps the bodies', async () => {
    expect(await invert('i|f ready:\n    start()\n    log()\nelse:\n    wait()\nafter()'))
      .toBe('if not ready:\n    wait()\nelse:\n    start()\n    log()\nafter()');
  });

  it('inverts comparisons and double negation without changing operands', async () => {
    const wrap = (condition: string) => `if |${condition}:\n    a()\nelse:\n    b()`;
    const cases: Array<[string, string]> = [
      ['x == 1', 'x != 1'], ['x != 1', 'x == 1'], ['x is None', 'x is not None'], ['x is not None', 'x is None'],
      ['x in items', 'x not in items'], ['x not in items', 'x in items'], ['not ready', 'ready'],
      ['not (a and b)', 'a and b'], ['not (x := f())', '(x := f())'],
    ];
    for (const [before, after] of cases) {
      expect(await invert(wrap(before))).toBe(`if ${after}:\n    b()\nelse:\n    a()`);
    }
  });

  it('adds parentheses only where precedence requires them', async () => {
    const wrap = (condition: string) => `if |${condition}:\n    a()\nelse:\n    b()`;
    const cases: Array<[string, string]> = [
      ['ready()', 'not ready()'], ['a.b[0]', 'not a.b[0]'], ['(a or b)', 'not (a or b)'],
      ['a and b', 'not (a and b)'], ['a < b', 'not (a < b)'], ['a < b < c', 'not (a < b < c)'],
      ['a + b', 'not (a + b)'], ['a if b else c', 'not (a if b else c)'],
    ];
    for (const [before, after] of cases) {
      expect(await invert(wrap(before))).toBe(`if ${after}:\n    b()\nelse:\n    a()`);
    }
  });

  it('keeps multiline conditions and inline bodies intact', async () => {
    expect(await invert('if |(a and\n        b):\n    x()\nelse:\n    y()'))
      .toBe('if not (a and\n        b):\n    y()\nelse:\n    x()');
    expect(await invert('if |a: x()\nelse: y()')).toBe('if not a: y()\nelse: x()');
    expect(await invert('if |not (a and\n        b):\n    x()\nelse:\n    y()'))
      .toBe('if (a and\n        b):\n    y()\nelse:\n    x()');
  });

  it('works for nested statements, tabs and CRLF, and only from the header', async () => {
    expect(await invert('def f():\n    if |a:\n        x()\n    else:\n        y()'))
      .toBe('def f():\n    if not a:\n        y()\n    else:\n        x()');
    expect(await invert('if a:\n\tif |b:\n\t\tx()\n\telse:\n\t\ty()')).toBe('if a:\n\tif not b:\n\t\ty()\n\telse:\n\t\tx()');
    expect(await invert('if |a:\r\n    x()\r\nelse:\r\n    y()')).toBe('if not a:\r\n    y()\r\nelse:\r\n    x()');
    expect(await invert('if a:\n    if b:\n        x()\n    else:\n        y|()\nelse:\n    z()')).toBeNull();
    expect(await invert('if a:\n    x()\nelse:\n    y()\n|')).toBeNull();
  });

  it('rejects if statements it cannot rewrite safely', async () => {
    expect(await invert('if |a:\n    x()')).toBeNull();
    expect(await invert('if |a:\n    x()\nelif b:\n    y()\nelse:\n    z()')).toBeNull();
    expect(await invert('if |a:  # why\n    x()\nelse:\n    y()')).toBeNull();
    expect(await invert('if |a:\n    x()\n# note\nelse:\n    y()')).toBeNull();
    expect(await invert('if |a:\n    x()\nelse:  # other\n    y()')).toBeNull();
    expect(await invert('if |a:\n    x()\nelse: y()')).toBeNull();
    expect(await invert('if |a:\n  x()\nelse:\n    y()')).toBeNull();
    expect(await invert('if |a:\n    x()\nelse:\n    y(')).toBeNull();
    expect(await invert('x = |1')).toBeNull();
  });
});
