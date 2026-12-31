import { expect, it } from 'vitest';
import { planExtractMethod } from '../../src/core/extract-method.js';
import { withAst } from '../helpers/ast.js';

async function plan(marked: string, indentUnit = '    ', eol = '\n') {
  const start = marked.indexOf('[|');
  const end = marked.indexOf('|]') - 2;
  const source = marked.replace('[|', '').replace('|]', '');
  const edit = await withAst(source, (root) => planExtractMethod(root, source, start, end, indentUnit, eol));
  const result = edit ? source.slice(0, edit.start) + edit.text + source.slice(edit.end) : null;
  return { edit, result };
}

it('extracts a function with inputs and a single output', async () => {
  const { edit, result } = await plan([
    'def run(a, b):',
    '    [|total = a + b',
    '    total *= 2|]',
    '    print(total)',
  ].join('\n'));
  expect(edit?.title).toBe('Extract function');
  expect(result).toBe([
    'def run(a, b):',
    '    total = ${1:extracted_function}(a, b)',
    '    print(total)',
    '',
    '',
    'def $1(a, b):',
    '    total = a + b',
    '    total *= 2',
    '    return total$0',
  ].join('\n'));
});

it('returns several outputs and treats local-only names as private', async () => {
  const { result } = await plan([
    'def run(a):',
    '    [|x = a + 1',
    '    tmp = x',
    '    y = tmp * 2|]',
    '    return x, y',
  ].join('\n'));
  expect(result).toContain('x, y = ${1:extracted_function}(a)');
  expect(result).toContain('    return x, y$0');
  expect(result).not.toContain('(a, tmp');
});

it('shadows comprehension and lambda names and ignores attributes and keywords', async () => {
  const { result } = await plan([
    'def run(items, k):',
    '    [|print([i for i in items], sorted(items, key=lambda v: v + k), k.items, sep=",")|]',
  ].join('\n'));
  expect(result).toContain('def $1(items, k):');
});

it('extracts from a method, using self only when needed', async () => {
  const withSelf = await plan([
    'class A:',
    '    def run(self, n):',
    '        [|print(self.n, n)|]',
    '        return 1',
  ].join('\n'));
  expect(withSelf.edit?.title).toBe('Extract method');
  expect(withSelf.result).toContain('        self.${1:extracted_method}(n)');
  expect(withSelf.result).toContain('    def $1(self, n):\n        print(self.n, n)');

  const noSelf = await plan([
    'class A:',
    '    def run(self, n):',
    '        [|print(n)|]',
  ].join('\n'));
  expect(noSelf.result).toContain('    @staticmethod\n    def $1(n):\n        print(n)');
});

it('passes loop-carried values and returns values used in later iterations', async () => {
  const { result } = await plan([
    'def run(xs):',
    '    acc = 0',
    '    for x in xs:',
    '        [|acc = acc + x|]',
    '    return acc',
  ].join('\n'));
  expect(result).toContain('acc = ${1:extracted_function}(acc, x)');
});

it('chooses unique names and keeps tabs, CRLF and snippet characters', async () => {
  const { result } = await plan([
    'def extracted_function():',
    '\ta = 1',
    '\t[|print("$1}")|]',
    '\treturn a',
  ].join('\r\n'), '\t', '\r\n');
  expect(result).toContain('${1:extracted_function_2}()');
  expect(result).toContain('def $1():\r\n\tprint("\\$1\\}")');
});

it('places nested functions after the enclosing definition', async () => {
  const { result } = await plan([
    'def outer():',
    '    def inner(a):',
    '        [|print(a)|]',
    '    inner(1)',
  ].join('\n'));
  expect(result).toContain('        ${1:extracted_function}(a)\n\n    def $1(a):\n        print(a)$0\n    inner(1)');
});

it('reads parameter shapes, subscript targets, loops with else, and nested definitions', async () => {
  const { result } = await plan([
    'def f(a, /, b: int, c=1, d: int = 2, *args, e=0, **kwargs):',
    '    def helper(z):',
    '        return z + outer_value',
    '    outer_value = 1',
    '    [|data[a] = b + c + d',
    '    obj.count += len(args)',
    '    while kwargs:',
    '        break',
    '    else:',
    '        print(helper)',
    '    for item in args:',
    '        continue',
    '    else:',
    '        print(lambda q=outer_value: q)',
    '        print({k: v for k, v in kwargs.items()}, [(p, q) for p, q in args])|]',
  ].join('\n'));
  expect(result).toContain('${1:extracted_function}(b, c, d, a, args, kwargs, helper, outer_value)');
  expect(result).not.toMatch(/outer_value, \w/);
});

it('treats parameters of a decorated method and a nested class helper correctly', async () => {
  const { result } = await plan([
    'class A:',
    '    @property',
    '    def run(this):',
    '        [|print(this.x)|]',
  ].join('\n'));
  expect(result).toContain('this.${1:extracted_method}()');
  expect(result).toContain('    @property\n    def run(this):');
});

it.each([
  ['module-level block', 'if True:\n    [|print(1)|]\n'],
  ['dedented continuation line', 'def f(a):\n    [|x = foo(\na)|]\n'],
  ['class body', 'class A:\n    [|x = 1|]\n'],
  ['return', 'def f(a):\n    [|return a|]\n'],
  ['yield', 'def f(a):\n    [|yield a|]\n'],
  ['await', 'async def f(a):\n    [|await a|]\n'],
  ['async for', 'async def f(a):\n    [|async for x in a:\n        pass|]\n'],
  ['nested def', 'def f():\n    [|def g():\n        pass|]\n'],
  ['break outside loop', 'def f(a):\n    for x in a:\n        [|break|]\n'],
  ['global', 'x = 1\ndef f():\n    global x\n    [|x = 2|]\n'],
  ['del', 'def f(a):\n    [|del a|]\n'],
  ['wildcard import', 'def f():\n    [|from os import *|]\n'],
  ['conditional output', 'def f(a):\n    [|if a:\n        y = 1|]\n    print(y)\n'],
  ['multiline string', 'def f():\n    [|x = """a\n    b"""|]\n'],
  ['docstring', 'def f():\n    [|"""Doc."""|]\n    pass\n'],
  ['partial statement', 'def f(a):\n    x = [|a + 1|]\n'],
  ['partial line', 'def f(a):\n    [|x = a|]; y = 1\n'],
  ['unindented line', 'def f(a):\n    if a:\n        [|x = 1\n    y = 2|]\n'],
  ['static method', 'class A:\n    @staticmethod\n    def f(a):\n        [|print(a)|]\n'],
  ['method without self', 'class A:\n    def f():\n        [|print(1)|]\n'],
  ['assigning self', 'class A:\n    def f(self):\n        [|self = 1|]\n'],
  ['syntax error', 'def f(a):\n    [|x = (|]\n'],
  ['comment only', 'def f(a):\n    [|# note|]\n    pass\n'],
  ['empty', 'def f(a):\n    [||]pass\n'],
])('rejects %s', async (_name, marked) => {
  expect((await plan(marked)).edit).toBeNull();
});

it('handles imports, with, walrus, annotations, and try/except bindings as stores', async () => {
  const { result } = await plan([
    'def f(path):',
    '    [|import os as o',
    '    with open(path) as fh:',
    '        data = fh.read()',
    '    if (n := len(data)) > 1:',
    '        pass',
    '    count: int = n',
    '    count += 1|]',
    '    print(o, count)',
  ].join('\n'));
  expect(result).toContain('o, count = ${1:extracted_function}(path)');
});
