import { describe, expect, it } from 'vitest';
import { planSplitJoinDeclaration } from '../../src/core/split-join-declaration.js';
import { withAst } from '../helpers/ast.js';

async function plan(marked: string, eol = '\n') {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  return withAst(source, (root) => planSplitJoinDeclaration(root, source, offset, eol).map((edit) => ({
    title: edit.title,
    result: source.slice(0, edit.start) + edit.text + source.slice(edit.end),
  })));
}

async function convert(marked: string, title: string, eol = '\n'): Promise<string | null> {
  return (await plan(marked, eol)).find((edit) => edit.title === title)?.result ?? null;
}

const splitChain = 'Split chained assignment';
const splitTuple = 'Split tuple assignment';
const joinChain = 'Join assignments into chained assignment';
const joinTuple = 'Join assignments into tuple assignment';

describe('split chained assignment', () => {
  it('assigns the first target and aliases the others', async () => {
    expect(await convert('|a = b = c = f(x)\nafter()', splitChain)).toBe('a = f(x)\nb = a\nc = a\nafter()');
    expect(await convert('def g():\n    a = |b = 1  # note', splitChain)).toBe('def g():\n    a = 1\n    b = a  # note');
    expect(await convert('|a = b = 1', splitChain, '\r\n')).toBe('a = 1\r\nb = a');
  });

  it.each([
    ['one target', '|a = 1'],
    ['attribute target', '|a = self.b = 1'],
    ['duplicate target', '|a = a = 1'],
    ['value reads a target', '|a = b = a + 1'],
    ['annotated', '|a: int = b = 1'],
    ['multiline', '|a = b = [\n    1,\n]'],
    ['walrus', '|a = b = (c := 1)'],
    ['shares the line', '|x = 1; a = b = 2'],
    ['comment inside', '|a = b = (1  # why\n)'],
  ])('is not offered for %s', async (_name, source) => {
    expect(await convert(source, splitChain)).toBeNull();
  });
});

describe('split tuple assignment', () => {
  it('assigns one value per target', async () => {
    expect(await convert('|a, b = 1, f(2)\nafter()', splitTuple)).toBe('a = 1\nb = f(2)\nafter()');
    expect(await convert('if x:\n    |(a, b, c) = (1, 2, 3)', splitTuple)).toBe('if x:\n    a = 1\n    b = 2\n    c = 3');
    expect(await convert('|a, b = b0, c', splitTuple)).toBe('a = b0\nb = c');
  });

  it.each([
    ['a swap', '|a, b = b, a'],
    ['later value reads an earlier target', '|a, b = 1, a + 1'],
    ['mismatched counts', '|a, b = 1, 2, 3'],
    ['single value', '|a, b = pair'],
    ['starred target', '|a, *b = 1, 2'],
    ['attribute target', '|a, self.b = 1, 2'],
    ['duplicate targets', '|a, a = 1, 2'],
    ['one target', '|a, = 1,'],
    ['starred value', '|a, b = *c, 2'],
  ])('is not offered for %s', async (_name, source) => {
    expect(await convert(source, splitTuple)).toBeNull();
  });
});

describe('join assignments', () => {
  it('joins adjacent aliases into a chain', async () => {
    expect(await convert('|a = f()\nb = a\nc = b\nafter()', joinChain)).toBe('a = b = c = f()\nafter()');
    expect(await convert('    |a = 1\n    b = a\n    c = 2', joinChain)).toBe('    a = b = 1\n    c = 2');
  });

  it('stops the chain at the first non-alias', async () => {
    expect(await convert('|a = 1\nb = a\nc = 2\nd = a', joinChain)).toBe('a = b = 1\nc = 2\nd = a');
    expect(await convert('|a = 1\nb = a\na2 = b', joinChain)).toBe('a = b = a2 = 1');
  });

  it.each([
    ['no alias', '|a = 1\nb = 2'],
    ['alias of something else', '|a = 1\nb = c'],
    ['alias reuses a target', '|a = 1\na = a'],
    ['attribute alias', '|a = 1\nself.b = a'],
    ['already chained', '|a = b = 1\nc = a'],
    ['comment between', '|a = 1  # why\nb = a'],
    ['blank line between', '|a = 1\n\nb = a'],
    ['different indentation', 'if x:\n    |a = 1\nb = a'],
    ['compound next statement', '|a = 1\nif a:\n    b = a'],
  ])('does not chain for %s', async (_name, source) => {
    expect(await convert(source, joinChain)).toBeNull();
  });

  it('joins independent adjacent assignments into a tuple', async () => {
    expect(await convert('|a = 1\nb = f(2)\nc = (3, 4)\nd = 1, 2\nafter()', joinTuple))
      .toBe('a, b, c, d = 1, f(2), (3, 4), (1, 2)\nafter()');
    expect(await convert('  |a = 1\n  b = 2', joinTuple, '\n')).toBe('  a, b = 1, 2');
    expect(await convert('|a = 1\r\nb = 2', joinTuple, '\r\n')).toBe('a, b = 1, 2');
  });

  it('stops before an assignment that depends on an earlier one', async () => {
    expect(await convert('|a = 1\nb = 2\nc = a + b\nd = 4', joinTuple)).toBe('a, b = 1, 2\nc = a + b\nd = 4');
    expect(await convert('|a = 1\nb = a', joinTuple)).toBeNull();
  });

  it.each([
    ['one assignment', '|a = 1\nprint(a)'],
    ['a duplicate target', '|a = 1\na = 2'],
    ['attribute target', '|a = 1\nself.b = 2'],
    ['a chained first statement', '|a = b = 1\nc = 2'],
    ['a tuple first statement', '|a, b = 1, 2\nc = 3'],
    ['an annotated statement', '|a = 1\nb: int = 2'],
    ['an await value', 'async def f():\n    |a = await x\n    b = 2'],
    ['blank-line separation', '|a = 1\n\nb = 2'],
  ])('does not join for %s', async (_name, source) => {
    expect(await convert(source, joinTuple)).toBeNull();
  });
});

describe('planSplitJoinDeclaration', () => {
  it('offers nothing off an assignment line', async () => {
    expect(await plan('|print(1)\nx = 1')).toEqual([]);
    expect(await plan('|x = 1; y = 2')).toEqual([]);
    expect(await plan('x = 1\n|')).toEqual([]);
  });

  it('is not offered for nested assignments on a compound line', async () => {
    expect(await plan('if a: |x = y = 1')).toEqual([]);
  });
});
