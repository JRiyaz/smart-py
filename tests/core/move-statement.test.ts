import { describe, expect, it } from 'vitest';
import { planMoveStatement } from '../../src/core/move-statement.js';
import { withAst } from '../helpers/ast.js';

async function move(marked: string, direction: 'up' | 'down', selectionEnd?: string): Promise<string | null> {
  const start = marked.indexOf('|');
  const source = marked.replace('|', '');
  const end = selectionEnd === undefined ? start : source.indexOf(selectionEnd, start) + selectionEnd.length;
  return withAst(source, (root) => {
    const plan = planMoveStatement(root, source, start, end, direction);
    if (!plan) return null;
    const result = source.slice(0, plan.start) + plan.newText + source.slice(plan.end);
    return result.slice(0, plan.selectionStart) + '|' + result.slice(plan.selectionStart);
  });
}

describe('planMoveStatement', () => {
  it('swaps whole statements and keeps the cursor on the moved statement', async () => {
    expect(await move('a = 1\nb = |2\nc = 3', 'up')).toBe('b = |2\na = 1\nc = 3');
    expect(await move('a = |1\nb = 2\nc = 3', 'down')).toBe('b = 2\na = |1\nc = 3');
  });

  it('moves multiline statements, decorators and nested blocks as a unit', async () => {
    expect(await move('x = 1\n@deco\ndef f(\n    a,\n):\n    |return a\ny = 2', 'up')).toBeNull();
    expect(await move('x = 1\n@deco\ndef f(\n    a,\n):\n    return a\ny = |2', 'up'))
      .toBe('x = 1\ny = |2\n@deco\ndef f(\n    a,\n):\n    return a');
    expect(await move('|x = 1\n@deco\ndef f(a):\n    return a', 'down')).toBe('@deco\ndef f(a):\n    return a\n|x = 1');
  });

  it('moves statements inside a nested block without leaving it', async () => {
    expect(await move('def f():\n    a = 1\n    b = |2\n    return a', 'up')).toBe('def f():\n    b = |2\n    a = 1\n    return a');
    expect(await move('def f():\n    b = |2\n    return b', 'up')).toBeNull();
    expect(await move('def f():\n    a = 1\n    return |a\nz = 1', 'down')).toBeNull();
  });

  it('carries attached leading and trailing comments but leaves detached comments in place', async () => {
    expect(await move('a = 1  # one\n# about b\nb = |2  # two', 'up')).toBe('# about b\nb = |2  # two\na = 1  # one');
    expect(await move('a = |1\n\n# detached\n\nb = 2', 'down')).toBe('b = 2\n\n# detached\n\na = |1');
  });

  it('keeps comments at a different indentation with the surrounding statement', async () => {
    expect(await move('a = 1\n  # loose\nb = |2', 'up')).toBe('b = |2\n  # loose\na = 1');
  });

  it('works from indentation, a selection, and preserves CRLF line endings', async () => {
    expect(await move('a = 1\n|b = 2', 'up')).toBe('|b = 2\na = 1');
    expect(await move('def f():\n    a = 1\n|    b = 2', 'up')).toBe('def f():\n    |b = 2\n    a = 1');
    expect(await move('a = 1\nb = |foo(1,\n  2)\nc = 3', 'up', '2)\n')).toBe('b = |foo(1,\n  2)\na = 1\nc = 3');
    expect(await move('a = 1\r\nb = |2', 'up')).toBe('b = |2\r\na = 1');
    expect(await move('if x:\n    "text"\n    |y = 1', 'up')).toBe('if x:\n    |y = 1\n    "text"');
  });

  it('rejects ambiguous or unsafe moves', async () => {
    expect(await move('a = 1\nb = 2', 'up')).toBeNull();
    expect(await move('|a = 1', 'down')).toBeNull();
    expect(await move('a = |1; b = 2', 'down')).toBeNull();
    expect(await move('"""Doc."""\n|import os', 'up')).toBeNull();
    expect(await move('def f():\n    """Doc."""\n    |x = 1', 'up')).toBeNull();
    expect(await move('|a = 1\nb = 2\nc = 3', 'up', 'b = 2')).toBeNull();
    expect(await move('a = 1\nb = 2\n|c = 3\nd = 4', 'up', 'd = 4')).toBeNull();
    expect(await move('a = 1\nb = |(', 'up')).toBeNull();
    expect(await move('a = 1\n|   \n\nb = 2', 'up', '   \n\n')).toBeNull();
  });
});
