import { describe, expect, it } from 'vitest';
import { planConvertConstructs } from '../../src/core/convert-constructs.js';
import { withAst } from '../helpers/ast.js';

async function convert(marked: string, title?: string, eol = '\n'): Promise<string | null> {
  const offset = marked.indexOf('|');
  const source = marked.replace('|', '');
  return withAst(source, (root) => {
    const edits = planConvertConstructs(root, source, offset, eol, '    ');
    const edit = edits.find((candidate) => title === undefined || candidate.title === title) ?? null;
    return edit ? source.slice(0, edit.start) + edit.text + source.slice(edit.end) : null;
  });
}

describe('lambda to def', () => {
  const title = 'Convert lambda to def';

  it('converts parameters, defaults and splats', async () => {
    expect(await convert('|f = lambda a, b=1, *c, **d: a + b\nafter()', title))
      .toBe('def f(a, b=1, *c, **d):\n    return a + b\nafter()');
    expect(await convert('def outer():\n    g| = lambda: 42  # note', title))
      .toBe('def outer():\n    def g():\n        return 42  # note');
  });

  it('honours the line ending', async () => {
    expect(await convert('f = |lambda x: x', title, '\r\n')).toBe('def f(x):\r\n    return x');
  });

  it.each([
    ['not an assignment', '|print(lambda: 1)'],
    ['tuple target', '|a, b = lambda: 1, 2'],
    ['annotated', '|f: object = lambda: 1'],
    ['not a lambda', '|f = 1'],
    ['yield inside', '|f = lambda: (yield)'],
    ['shares the line', '|x = 1; f = lambda: 1'],
    ['cursor elsewhere', 'f = lambda: 1\n|pass'],
  ])('rejects %s', async (_name, source) => {
    expect(await convert(source, title)).toBeNull();
  });
});

describe('def to lambda', () => {
  const title = 'Convert def to lambda';

  it('converts a single return', async () => {
    expect(await convert('|def add(a, b=2, *rest):\n    return a + b\nafter()', title))
      .toBe('add = lambda a, b=2, *rest: a + b\nafter()');
    expect(await convert('|def zero():\n    return 0', title)).toBe('zero = lambda: 0');
    expect(await convert('class A:\n    de|f get(self): return self.x', title)).toBe('class A:\n    get = lambda self: self.x');
  });

  it('parenthesises values a lambda cannot hold bare', async () => {
    expect(await convert('|def pair(a):\n    return a, 1', title)).toBe('pair = lambda a: (a, 1)');
    expect(await convert('|def pick(a):\n    return 1 if a else 2', title)).toBe('pick = lambda a: (1 if a else 2)');
  });

  it.each([
    ['two statements', '|def f():\n    x = 1\n    return x'],
    ['bare return', '|def f():\n    return'],
    ['docstring only', '|def f():\n    "doc"'],
    ['annotated parameter', '|def f(a: int):\n    return a'],
    ['annotated default', '|def f(a: int = 1):\n    return a'],
    ['return type', '|def f() -> int:\n    return 1'],
    ['decorated', '@dec\n|def f():\n    return 1'],
    ['async', '|async def f():\n    return 1'],
    ['await', '|async def f():\n    return await g()'],
    ['comment', '|def f():\n    # why\n    return 1'],
    ['multiline parameters', '|def f(\n    a,\n):\n    return a'],
    ['multiline value', '|def f():\n    return (1 +\n        2)'],
  ])('rejects %s', async (_name, source) => {
    expect(await convert(source, title)).toBeNull();
  });
});

describe('for loop to list comprehension', () => {
  const title = 'Convert for loop to list comprehension';

  it('converts append loops with and without filters', async () => {
    expect(await convert('out = []\n|for x in xs:\n    out.append(x * 2)\nuse(out)', title))
      .toBe('out = [x * 2 for x in xs]\nuse(out)');
    expect(await convert('def f(xs):\n    out = []\n    |for a, b in xs:\n        if a:\n            if b > 1:\n                out.append(a)\n    return out', title))
      .toBe('def f(xs):\n    out = [a for a, b in xs if a if b > 1]\n    return out');
  });

  it('parenthesises conditional pieces', async () => {
    expect(await convert('out = []\n|for x in a if c else b:\n    if x if y else z:\n        out.append(x)', title))
      .toBe('out = [x for x in (a if c else b) if (x if y else z)]');
    expect(await convert('out = []\n|for x in 1, 2:\n    out.append(x)', title)).toBe('out = [x for x in (1, 2)]');
  });

  it('keeps the loop variable only when nothing after the loop mentions it', async () => {
    expect(await convert('out = []\n|for x in xs:\n    out.append(x)\ny = 1', title)).toBe('out = [x for x in xs]\ny = 1');
    expect(await convert('out = []\n|for x in xs:\n    out.append(x)\nx = 1', title)).toBeNull();
    expect(await convert('def f(xs):\n    out = []\n    |for x in xs:\n        out.append(x)\n    return x', title)).toBeNull();
  });

  it.each([
    ['no list initialiser', '|for x in xs:\n    out.append(x)'],
    ['list not empty', 'out = [1]\n|for x in xs:\n    out.append(x)'],
    ['separated by a comment', 'out = []\n# c\n|for x in xs:\n    out.append(x)'],
    ['initialiser is not a name', 'o.out = []\n|for x in xs:\n    o.out.append(x)'],
    ['different list', 'out = []\n|for x in xs:\n    other.append(x)'],
    ['not append', 'out = []\n|for x in xs:\n    out.extend(x)'],
    ['two statements', 'out = []\n|for x in xs:\n    log()\n    out.append(x)'],
    ['else branch inside', 'out = []\n|for x in xs:\n    if x:\n        out.append(x)\n    else:\n        pass'],
    ['for-else', 'out = []\n|for x in xs:\n    out.append(x)\nelse:\n    pass'],
    ['async for', 'async def f():\n    out = []\n    |async for x in xs:\n        out.append(x)'],
    ['list in iterable', 'out = []\n|for x in out:\n    out.append(x)'],
    ['list in element', 'out = []\n|for x in xs:\n    out.append(len(out))'],
    ['starred argument', 'out = []\n|for x in xs:\n    out.append(*x)'],
    ['two arguments', 'out = []\n|for x in xs:\n    out.append(x, 1)'],
    ['generator argument', 'out = []\n|for x in xs:\n    out.append(y for y in x)'],
    ['walrus', 'out = []\n|for x in xs:\n    out.append(y := x)'],
    ['await', 'async def f():\n    out = []\n    |for x in xs:\n        out.append(await x)'],
    ['class body', 'class A:\n    out = []\n    |for x in xs:\n        out.append(x)'],
    ['multiline element', 'out = []\n|for x in xs:\n    out.append(f(\n        x))'],
    ['comment', 'out = []\n|for x in xs:\n    out.append(x)  # c'],
    ['cursor elsewhere', 'out = []\nfor x in xs:\n    |out.append(x)'],
  ])('rejects %s', async (_name, source) => {
    expect(await convert(source, title)).toBeNull();
  });
});

describe('list comprehension to for loop', () => {
  const title = 'Convert list comprehension to for loop';

  it('expands clauses into nested loops and conditions', async () => {
    expect(await convert('|out = [x * 2 for x in xs]\nuse(out)', title))
      .toBe('out = []\nfor x in xs:\n    out.append(x * 2)\nuse(out)');
    expect(await convert('def f(xs):\n    o|ut = [a + b for a in xs if a for b in a if b > 1]', title))
      .toBe('def f(xs):\n    out = []\n    for a in xs:\n        if a:\n            for b in a:\n                if b > 1:\n                    out.append(a + b)');
  });

  it('honours the line ending and tab indentation', async () => {
    expect(await convert('|out = [x for x in xs]', title, '\r\n')).toBe('out = []\r\nfor x in xs:\r\n    out.append(x)');
  });

  it.each([
    ['set comprehension', '|out = {x for x in xs}'],
    ['generator', '|out = (x for x in xs)'],
    ['async clause', 'async def f():\n    |out = [x async for x in xs]'],
    ['walrus', '|out = [y for x in xs if (y := x)]'],
    ['self reference', '|out = [x for x in out]'],
    ['annotated', '|out: list = [x for x in xs]'],
    ['multiline', '|out = [x\n    for x in xs]'],
    ['shares the line', '|a = 1; out = [x for x in xs]'],
  ])('rejects %s', async (_name, source) => {
    expect(await convert(source, title)).toBeNull();
  });
});

describe('if/elif chain to match', () => {
  const title = 'Convert if/elif chain to match';

  it('converts equality chains with an else branch', async () => {
    expect(await convert('|if cmd == "go":\n    run()\nelif cmd == "stop":\n    halt()\n    log()\nelse:\n    ignore()\nafter()', title))
      .toBe('match cmd:\n    case "go":\n        run()\n    case "stop":\n        halt()\n        log()\n    case _:\n        ignore()\nafter()');
  });

  it('merges or-chains, negative numbers and attribute subjects inside nested code', async () => {
    expect(await convert('def f(self):\n    |if self.code == 1 or self.code == -2 or self.code == 3.5:\n        a()\n\n        b()\n    elif self.code == 4:\n        c()', title))
      .toBe('def f(self):\n    match self.code:\n        case 1 | -2 | 3.5:\n            a()\n\n            b()\n        case 4:\n            c()');
  });

  it('honours the line ending', async () => {
    expect(await convert('|if x == 1:\n    a()\nelif x == 2:\n    b()', title, '\r\n'))
      .toBe('match x:\r\n    case 1:\r\n        a()\r\n    case 2:\r\n        b()');
  });

  it('maps identity checks and literal membership onto patterns', async () => {
    expect(await convert('|if x is None:\n    a()\nelif x in (1, "b") or x in [2.5, -3]:\n    b()\nelif x is True:\n    c()', title))
      .toBe('match x:\n    case None:\n        a()\n    case 1 | "b" | 2.5 | -3:\n        b()\n    case True:\n        c()');
  });

  it.each([
    ['not equality', '|if x != 1:\n    a()\nelif x == 2:\n    b()'],
    ['is not', '|if x is not None:\n    a()\nelif x == 2:\n    b()'],
    ['not in', '|if x not in (1, 2):\n    a()\nelif x == 3:\n    b()'],
    ['is with a number', '|if x is 1:\n    a()\nelif x == 2:\n    b()'],
    ['in a variable', '|if x in items:\n    a()\nelif x == 2:\n    b()'],
    ['in an empty tuple', '|if x in ():\n    a()\nelif x == 2:\n    b()'],
    ['in a set', '|if x in {1, 2}:\n    a()\nelif x == 2:\n    b()'],
    ['in with names', '|if x in (1, y):\n    a()\nelif x == 2:\n    b()'],
    ['in with booleans', '|if x in (True, 2):\n    a()\nelif x == 2:\n    b()'],
    ['== None', '|if x == None:\n    a()\nelif x == 2:\n    b()'],
    ['a lone if', '|if x == 1:\n    a()'],
    ['if/else only', '|if x == 1:\n    a()\nelse:\n    b()'],
    ['different subjects', '|if x == 1:\n    a()\nelif y == 2:\n    b()'],
    ['different subjects in an or', '|if x == 1 or y == 2:\n    a()\nelif x == 3:\n    b()'],
    ['chained comparison', '|if x == 1 == y:\n    a()\nelif x == 2:\n    b()'],
    ['and operator', '|if x == 1 and x == 2:\n    a()\nelif x == 3:\n    b()'],
    ['boolean literal', '|if x == True:\n    a()\nelif x == 2:\n    b()'],
    ['f-string', '|if x == f"a{y}":\n    a()\nelif x == 2:\n    b()'],
    ['concatenated strings', '|if x == "a" "b":\n    a()\nelif x == 2:\n    b()'],
    ['non-literal', '|if x == y:\n    a()\nelif x == 2:\n    b()'],
    ['positive sign', '|if x == +1:\n    a()\nelif x == 2:\n    b()'],
    ['call subject', '|if f() == 1:\n    a()\nelif f() == 2:\n    b()'],
    ['subscript subject', '|if a[0] == 1:\n    a()\nelif a[0] == 2:\n    b()'],
    ['inline body', '|if x == 1: a()\nelif x == 2:\n    b()'],
    ['inline else', '|if x == 1:\n    a()\nelif x == 2:\n    b()\nelse: c()'],
    ['comment', '|if x == 1:\n    a()  # why\nelif x == 2:\n    b()'],
    ['multiline string', '|if x == 1:\n    a("""\n    t""")\nelif x == 2:\n    b()'],
    ['syntax error', '|if x == 1:\n    a(\nelif x == 2:\n    b()'],
    ['cursor on an elif', 'if x == 1:\n    a()\n|elif x == 2:\n    b()'],
  ])('rejects %s', async (_name, source) => {
    expect(await convert(source, title)).toBeNull();
  });
});

describe('dict() call and literal', () => {
  it('converts a keyword dict() call to a literal', async () => {
    expect(await convert('cfg = di|ct(a=1, b=f(x))', 'Convert dict() call to literal')).toBe('cfg = {"a": 1, "b": f(x)}');
    expect(await convert('cfg = |dict()', 'Convert dict() call to literal')).toBe('cfg = {}');
  });

  it.each([
    ['positional argument', 'cfg = |dict(pairs)'],
    ['unpacking', 'cfg = |dict(**base, a=1)'],
    ['multiline', 'cfg = |dict(a=1,\n    b=2)'],
    ['other function', 'cfg = |mapping(a=1)'],
    ['walrus value', 'cfg = |dict(a=(y := 1))'],
    ['cursor outside', 'cfg = dict(a=1)|'.replace('|', '\n|')],
  ])('rejects dict() with %s', async (_name, source) => {
    expect(await convert(source, 'Convert dict() call to literal')).toBeNull();
  });

  it('converts an identifier-keyed literal to dict()', async () => {
    expect(await convert('cfg = {"a": 1, \'b_2\': f(x)|}', 'Convert dict literal to dict() call')).toBe('cfg = dict(a=1, b_2=f(x))');
    expect(await convert('cfg = |{}', 'Convert dict literal to dict() call')).toBe('cfg = dict()');
    expect(await convert('cfg = {"a": {"b|": 1}}', 'Convert dict literal to dict() call')).toBe('cfg = {"a": dict(b=1)}');
  });

  it.each([
    ['non-identifier key', '|{"a-b": 1}'],
    ['number key', '|{1: 1}'],
    ['name key', '|{a: 1}'],
    ['keyword key', '|{"class": 1}'],
    ['duplicate key', '|{"a": 1, "a": 2}'],
    ['prefixed key', '|{b"a": 1}'],
    ['f-string key', '|{f"a": 1}'],
    ['escaped key', '|{"a\\n": 1}'],
    ['unpacking', '|{**base, "a": 1}'],
    ['set', '|{"a", "b"}'],
    ['multiline', '|{"a": 1,\n "b": 2}'],
  ])('rejects dict literal with %s', async (_name, source) => {
    expect(await convert(source, 'Convert dict literal to dict() call')).toBeNull();
  });
});

describe('planConvertConstructs', () => {
  it('offers nothing when the cursor is not on a convertible statement', async () => {
    expect(await convert('|x = 1')).toBeNull();
  });
});
