import { describe, expect, it } from 'vitest';
import { planConvertMethodKind } from '../../src/core/convert-method-kind.js';
import { withAst } from '../helpers/ast.js';

async function convert(marked: string, title: string, eol = '\n'): Promise<string | null> {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  return withAst(source, (root) => {
    const edit = planConvertMethodKind(root, source, offset, eol).find((candidate) => candidate.title === title);
    return edit ? source.slice(0, edit.start) + edit.text + source.slice(edit.end) : null;
  });
}

async function titles(marked: string): Promise<string[]> {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  return withAst(source, (root) => planConvertMethodKind(root, source, offset, '\n').map((edit) => edit.title));
}

const toStatic = 'Convert to static method';
const toClass = 'Convert to class method';
const toInstance = 'Convert to instance method';

describe('instance method', () => {
  it('becomes a static method', async () => {
    expect(await convert('class A:\n    de|f f(self, x, y=1):\n        return x + y', toStatic))
      .toBe('class A:\n    @staticmethod\n    def f(x, y=1):\n        return x + y');
    expect(await convert('class A:\n    |def f(self):\n        pass', toStatic, '\r\n'))
      .toBe('class A:\n    @staticmethod\r\n    def f():\n        pass');
    expect(await convert('class A:\n    |def f(self, ):\n        pass', toStatic)).toBe('class A:\n    @staticmethod\n    def f():\n        pass');
    expect(await convert('class A:\n    |async def f(this: "A", x):\n        return x', toStatic))
      .toBe('class A:\n    @staticmethod\n    async def f(x):\n        return x');
  });

  it('becomes a class method with the receiver renamed', async () => {
    expect(await convert('class A:\n    |def f(this, x):\n        return x', toClass))
      .toBe('class A:\n    @classmethod\n    def f(cls, x):\n        return x');
    expect(await convert('class A:\n    |def f(self):\n        pass', toClass))
      .toBe('class A:\n    @classmethod\n    def f(cls):\n        pass');
  });

  it('offers both conversions', async () => {
    expect(await titles('class A:\n    |def f(self):\n        pass')).toEqual([toStatic, toClass]);
  });

  it.each([
    ['uses the receiver', 'class A:\n    |def f(self):\n        return self.x'],
    ['uses super', 'class A:\n    |def f(self):\n        return super().f()'],
    ['nested use', 'class A:\n    |def f(self):\n        return lambda: self'],
    ['module function', '|def f(self):\n    pass'],
    ['nested in a method', 'class A:\n    def g(self):\n        |def f(self):\n            pass'],
    ['dunder', 'class A:\n    |def __init__(self):\n        pass'],
    ['no parameters', 'class A:\n    |def f():\n        pass'],
    ['starred first parameter', 'class A:\n    |def f(*args):\n        pass'],
    ['defaulted first parameter', 'class A:\n    |def f(self=None):\n        pass'],
    ['property', 'class A:\n    @property\n    |def f(self):\n        return 1'],
    ['two decorators', 'class A:\n    @a\n    @staticmethod\n    |def f(x):\n        pass'],
    ['attribute decorator', 'class A:\n    @abc.staticmethod\n    |def f(x):\n        pass'],
    ['call decorator', 'class A:\n    @cache()\n    |def f(self):\n        pass'],
    ['cursor off the header', 'class A:\n    def f(self):\n        |pass'],
    ['syntax error', 'class A:\n    |def f(self:\n        pass'],
  ])('is not offered when %s', async (_name, source) => {
    expect(await titles(source)).toEqual([]);
  });

  it('only offers the conversion a comment does not block', async () => {
    expect(await titles('class A:\n    |def f(self,  # why\n          x):\n        pass')).toEqual([toClass]);
  });

  it('refuses a class method when cls is already a name', async () => {
    expect(await convert('class A:\n    |def f(self, cls):\n        pass', toClass)).toBeNull();
    expect(await convert('class A:\n    |def f(self: "A"):\n        pass', toClass)).toBeNull();
    expect(await convert('class A:\n    |def f(self: "A"):\n        pass', toStatic))
      .toBe('class A:\n    @staticmethod\n    def f():\n        pass');
  });
});

describe('static method', () => {
  it('gains a receiver', async () => {
    expect(await convert('class A:\n    @staticmethod\n    |def f(x):\n        return x', toInstance))
      .toBe('class A:\n    def f(self, x):\n        return x');
    expect(await convert('class A:\n    |@staticmethod\n    def f():\n        pass', toInstance))
      .toBe('class A:\n    def f(self):\n        pass');
    expect(await convert('class A:\n    @staticmethod\n    |def f(x):\n        pass', toClass))
      .toBe('class A:\n    @classmethod\n    def f(cls, x):\n        pass');
  });

  it('refuses when the receiver name is already used', async () => {
    expect(await titles('class A:\n    @staticmethod\n    |def f(self, x):\n        pass')).toEqual([toClass]);
    expect(await titles('class A:\n    @staticmethod\n    |def f(x):\n        return cls(x)')).toEqual([toInstance]);
  });

  it('refuses when a comment separates decorator and def', async () => {
    expect(await titles('class A:\n    @staticmethod\n    # why\n    |def f(x):\n        pass')).toEqual([]);
  });
});

describe('class method', () => {
  it('becomes an instance or static method', async () => {
    expect(await convert('class A:\n    @classmethod\n    |def f(cls, x):\n        return x', toInstance))
      .toBe('class A:\n    def f(self, x):\n        return x');
    expect(await convert('class A:\n    @classmethod\n    |def f(klass, x):\n        return x', toStatic))
      .toBe('class A:\n    @staticmethod\n    def f(x):\n        return x');
    expect(await convert('class A:\n    @classmethod\n    |def f(cls):\n        pass', toStatic))
      .toBe('class A:\n    @staticmethod\n    def f():\n        pass');
  });

  it('is left alone when the class is used', async () => {
    expect(await titles('class A:\n    @classmethod\n    |def f(cls):\n        return cls()')).toEqual([]);
  });
});
