import { describe, expect, it } from 'vitest';
import { planConvertFString } from '../../src/core/convert-fstring.js';
import { withAst } from '../helpers/ast.js';

describe('Convert to f-string', () => {
  it.each([
    ['"Hello, {}".format(name)', 'f"Hello, {name}"'],
    ['"Hello, %s" % (name,)', 'f"Hello, {name!s}"'],
    ['"Hello, %s" % "Ada"', 'f\'Hello, {"Ada"!s}\''],
    [`'{} it is'.format('Ada')`, `f"{'Ada'} it is"`],
    ['"{}".format({1, 2})', 'f"{({1, 2})}"'],
    ['"{{{0}}}".format(value)', 'f"{{{value}}}"'],
    ['"{{ok}} %s (100%%)" % (value,)', 'f"{{{{ok}}}} {value!s} (100%)"'],
  ])('converts %s', async (source, expected) => {
    const plan = await withAst(source, (root) => planConvertFString(root, source, 1));
    expect(plan?.text).toBe(expected);
    expect(await withAst(expected, (root) => root.hasError)).toBe(false);
  });

  it.each([
    '"Hi %s" % unknown',
    '"%s %" % (value,)',
    '"%s" % (*values,)',
    '"{}" + name',
    'f("{}")',
    '"{}".join(values)',
    '"{}".format(first, second)',
    'r"{}".format(value)',
    `"{}".format("'")`,
    String.raw`"{}".format("a\nb")`,
    '"{0}{0}".format(get())',
    '"{x}".format(x=1)',
    '"{:02}".format(n)',
  ])
    ('does not offer an unsafe rewrite for %s', async (source) => {
      expect(await withAst(source, (root) => planConvertFString(root, source, 1))).toBeNull();
    });
});
