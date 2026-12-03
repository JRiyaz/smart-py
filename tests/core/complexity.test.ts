import { describe, expect, it } from 'vitest';
import { collectFunctionMetrics, findComplexityIssues } from '../../src/core/complexity.js';
import { withAst } from '../helpers/ast.js';

const metricsOf = (source: string) => withAst(source, collectFunctionMetrics);

describe('cognitive complexity', () => {
  it('adds nesting penalties and flat increments for elif and else', async () => {
    const [metrics] = await metricsOf([
      'def a(x):',
      '    if x:',
      '        for i in x:',
      '            if i and x:',
      '                pass',
      '    elif x:',
      '        pass',
      '    else:',
      '        pass',
    ].join('\n'));
    expect(metrics?.cognitive).toBe(9);
  });

  it('counts each sequence of identical boolean operators once', async () => {
    const [metrics] = await metricsOf('def a(a, b, c, d):\n    return a and b and c or d');
    expect(metrics?.cognitive).toBe(2);
  });

  it('counts ternaries, except clauses and match, but not try/else', async () => {
    const [ternary, handler, matcher] = await metricsOf([
      'def t(a, b, c):',
      '    return a if b else c',
      'def h():',
      '    try:',
      '        pass',
      '    except ValueError:',
      '        pass',
      '    else:',
      '        pass',
      'def m(v):',
      '    match v:',
      '        case 1:',
      '            pass',
    ].join('\n'));
    expect([ternary?.cognitive, handler?.cognitive, matcher?.cognitive]).toEqual([1, 1, 1]);
  });

  it('nests lambdas and measures nested functions separately', async () => {
    const [outer, inner, owner] = await metricsOf([
      'def outer(x):',
      '    def inner():',
      '        if x:',
      '            pass',
      'def owner(a, b, c, y):',
      '    if a:',
      '        f = lambda: (b if c else y)',
    ].join('\n'));
    expect([outer?.cognitive, inner?.cognitive, owner?.cognitive]).toEqual([0, 1, 4]);
  });
});

describe('other metrics', () => {
  it('computes cyclomatic complexity and ignores wildcard cases', async () => {
    const [plain, matcher] = await metricsOf([
      'def f(a, b, y):',
      '    if a and b:',
      '        pass',
      '    for x in y:',
      '        pass',
      'def m(v):',
      '    match v:',
      '        case 1:',
      '            pass',
      '        case _:',
      '            pass',
    ].join('\n'));
    expect(plain?.cyclomatic).toBe(4);
    expect(matcher?.cyclomatic).toBe(2);
  });

  it('excludes self, cls and separators from the parameter count', async () => {
    const [method, keywordOnly, plain] = await metricsOf([
      'class C:',
      '    def m(self, a, b=1, *args, **kw): pass',
      '    def k(cls, *, a: int): pass',
      '    def p(a): pass',
    ].join('\n'));
    expect([method?.parameters, keywordOnly?.parameters, plain?.parameters]).toEqual([4, 1, 1]);
  });

  it('counts statements in nested blocks but not comments or nested function bodies', async () => {
    const [outer] = await metricsOf([
      'def f(x):',
      '    # note',
      '    a = 1',
      '    if x:',
      '        b = 2',
      '        c = 3',
      '    def inner():',
      '        d = 4',
      '        e = 5',
    ].join('\n'));
    expect(outer?.statements).toBe(5);
  });
});

describe('findComplexityIssues', () => {
  const source = 'x = 1\ndef compute(a, b, c):\n    if a:\n        if b:\n            if c:\n                pass\n';

  it('reports each exceeded limit on the function name', async () => {
    const issues = await withAst(source, (root) =>
      findComplexityIssues(root, { cognitive: 5, cyclomatic: 3, parameters: 2, statements: 0 }),
    );
    expect(issues.map(({ code }) => code)).toEqual(['PCL-COGNITIVE', 'PCL-CYCLOMATIC', 'PCL-PARAMETERS']);
    expect(issues[0]).toMatchObject({
      source: 'complexity', line: 1, column: 4, endLine: 1, endColumn: 11, severity: 'warning',
      message: 'Cognitive complexity of "compute" is 6 (allowed 5).',
    });
  });

  it('reports nothing when limits are met or disabled', async () => {
    const issues = await withAst(source, (root) =>
      findComplexityIssues(root, { cognitive: 6, cyclomatic: 4, parameters: 3, statements: 0 }),
    );
    expect(issues).toEqual([]);
  });
});
