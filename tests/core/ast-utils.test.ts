import { afterAll, expect, it, vi } from 'vitest';
import { Node } from 'web-tree-sitter';
import {
  collectInheritedMethods, collectKnownIdentifiers, collectLocalDictKeys, extractPostfixTarget,
  findStringNodeAtOffset, resolveMethodScopeContext,
} from '../../src/core/ast-utils.js';
import { PythonAstEngine } from '../../src/core/parser.js';
import { withAst } from '../helpers/ast.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

it('extracts a multiline call before a reserved postfix trigger without consuming its assignment', async () => {
  const source = 'value = build(\n    item,\n).return';
  const target = await extractPostfixTarget(engine, source, 2, 8);
  expect(target).toMatchObject({
    exprText: 'build(\n    item,\n)',
    startPosition: { row: 0, column: 8 },
    isStandaloneStatement: false,
  });

  expect(await extractPostfixTarget(engine, '# comment.return', 0, 16)).toBeNull();
});

it.each(['1.pr', 'from .pr', '.pr', 'not_a_postfix', 'text = "a.pr {remaining}"'])(
  'does not treat non-postfix Python input as an expression: %s',
  async (source) => {
    const cursor = source.endsWith('}"') ? source.indexOf(' {') : source.length;
    expect(await extractPostfixTarget(engine, source, 0, cursor)).toBeNull();
  },
);

it('preserves CRLF source spans and rejects unavailable or misplaced postfix targets', async () => {
  const uri = 'vscode-notebook-cell:///example.ipynb#1';
  const source = 'if ready:\r\n    process(\r\n        item\r\n    ).pr';
  expect(await extractPostfixTarget(engine, source, 3, 8, { uri, version: 1 })).toMatchObject({
    exprText: 'process(\r\n        item\r\n    )',
    startPosition: { row: 1, column: 4 },
    isStandaloneStatement: true,
  });
  expect(await extractPostfixTarget(engine, source, 4, 8)).toBeNull();
  expect(await extractPostfixTarget(engine, 'f"{item.pr}"', 0, 10)).toBeNull();
  expect(await extractPostfixTarget(engine, 'value = + .pr', 0, 13)).toBeNull();
  const parse = vi.spyOn(engine, 'parseTransient').mockResolvedValueOnce(null);
  try {
    expect(await extractPostfixTarget(engine, 'items.pr', 0, 8)).toBeNull();
  } finally {
    parse.mockRestore();
    engine.evictDocument(uri);
  }
});

it('deduplicates inherited methods in a diamond and skips unresolved bases', async () => {
  const source = [
    'class Root:',
    '    def duplicate(self): pass',
    '    def inherited(self): pass',
    'class Mixin(Root):',
    '    """Mixin documentation."""',
    '    @classmethod',
    '    def duplicate(cls): pass',
    'class Left(Root):',
    '    def overridden(self): pass',
  ].join('\n');
  await withAst(source, (root) => {
    const methods = collectInheritedMethods(root, ['Mixin', 'Left'], new Set(['overridden']));
    expect(methods.map(({ name, baseClassName }) => [name, baseClassName])).toEqual([
      ['duplicate', 'Mixin'], ['inherited', 'Root'],
    ]);
    expect(collectInheritedMethods(root, ['Mixin', 'External'], new Set())).toEqual([]);
  });
});

it('stops revisiting cyclic bases in files being edited', async () => {
  const source = 'class Draft(Draft):\n    def run(self): pass';
  await withAst(source, (root) => {
    expect(collectInheritedMethods(root, ['Draft'], new Set())).toEqual([]);
  });
});

it('does not generate overrides for conflicting precedence orders', async () => {
  const source = [
    'import helpers',
    'class A:', '    def run(self): pass',
    'class B: pass', 'class Left(A,  # left order', '           B): pass', 'class Right(B, A): pass',
  ].join('\n');
  await withAst(source, (root) => {
    expect(collectInheritedMethods(root, ['Left'], new Set()).map(({ name }) => name)).toEqual(['run']);
    expect(collectInheritedMethods(root, ['Left', 'Right'], new Set())).toEqual([]);
  });
});

it('finds existing receiver fields and places generated assignments after a constructor docstring', async () => {
  const source = [
    'class Service:',
    '    def __init__(instance, name, *args, **kwargs):',
    '        """Create a service."""',
    '        instance.name = name',
    '        other.field = 1',
    '        count = 2',
  ].join('\n');
  await withAst(source, (root) => {
    const scope = resolveMethodScopeContext(root, source, 4, 17);
    expect(scope.enclosingFunction).toMatchObject({
      existingSelfAttrs: new Set(['name']), bodyInsertRow: 3, bodyIndent: '        ',
    });

  });
});

it('finds decorated methods and infers receivers for completed and empty methods', async () => {
  const source = [
    'class Service(pkg.Base, metaclass=Factory):',
    '    """Documentation."""',
    '    @classmethod()',
    '    def make(cls):',
    '        return cls()',
    '',
    '    # next method',
    '    def empty():',
  ].join('\n');
  await withAst(source, (root) => {
    const make = resolveMethodScopeContext(root, source, 4, 12);
    expect(make).toMatchObject({
      enclosingClass: { name: 'Service', baseClasses: null, existingMethods: new Set(['make', 'empty']) },
      enclosingFunction: { name: 'make', decorators: ['classmethod()'] },
      receiverKind: 'cls',
    });
    const empty = resolveMethodScopeContext(root, source, 7, 16);
    expect(empty.enclosingFunction).toMatchObject({ name: 'empty', params: [], bodyInsertRow: 8, bodyIndent: '        ' });
    expect(resolveMethodScopeContext(root, source, 6, 8).enclosingClass?.name).toBe('Service');
  });
});

it('resolves a method at an indented cursor beyond the last parsed statement', async () => {
  const source = 'class Service:\n    def fetch(self):\n        return 1\n\n        ';
  await withAst(source, (root) => {
    const scope = resolveMethodScopeContext(root, source, 4, 8);
    expect(scope.enclosingClass?.name).toBe('Service');
    expect(scope.enclosingFunction?.name).toBe('fetch');
  });
});

it('reads constructor and literal dict keys without treating numeric entries and unpacking as string keys', async () => {
  const source = 'data = dict(items=1, **options)\ndata = {1: "ignore", "port": 2, **other}\ndata[2] = 9\ndata[""] = 1\ndata[r\'\'] = 2\ndata = make_mapping()';
  await withAst(source, (root) => {
    expect(collectLocalDictKeys(root, 'data', source.length)).toEqual(['items', 'port']);
    expect(collectLocalDictKeys(root, 'missing', source.length)).toEqual([]);
  });
});

it('looks in an enclosing scope but excludes shadowed bindings and unrelated class namespaces', async () => {
  const source = [
    'data = {"module": 1}',
    'class Example:',
    '    data = {"class": 1}',
    '    def read(self):',
    '        return data["module"]',
    'def outer():',
    '    data = {"outer": 1}',
    '    def read():',
    '        data["extra"] = 1',
    '        return data["extra"]',
    '    def read_arg(data):',
    '        return data["unknown"]',
  ].join('\n');
  await withAst(source, (root) => {
    const keysAt = (expr: string) => collectLocalDictKeys(root, 'data', source.lastIndexOf(expr));
    expect(keysAt('data["module"]')).toEqual(['module']);
    expect(keysAt('data["extra"]')).toEqual(['extra', 'outer']);
    expect(keysAt('data["unknown"]')).toEqual([]);
  });
});

it('does not guess keys when a directive changes the binding or a local assignment follows the lookup', async () => {
  const source = [
    'data = {"module": 1}',
    'def rebind():',
    '    global unrelated, data',
    '    return data["global"]',
    'def local():',
    '    global unrelated',
    '    data += update',
    '    result = data["later"]',
    '    data = {"future": 1}',
  ].join('\n');
  await withAst(source, (root) => {
    for (const expression of ['data["global"]', 'data["later"]']) {
      expect(collectLocalDictKeys(root, 'data', source.indexOf(expression))).toEqual([]);
    }
  });
});

it('retains identifiers and parameters when the WASM binding reports null entries', async () => {
  const source = 'class Repo:\n    def run(self, value):\n        return value';
  await withAst(source, (root) => {
    const descendantsOfType = root.descendantsOfType.bind(root);
    const namedChildren = Object.getOwnPropertyDescriptor(Node.prototype, 'namedChildren')!.get!;
    const descendants = vi.spyOn(root, 'descendantsOfType').mockImplementation((...args) => [
      null, ...descendantsOfType(...args),
    ]);
    const children = vi.spyOn(Node.prototype, 'namedChildren', 'get').mockImplementation(function (this: Node) {
      const actual = namedChildren.call(this) as Node['namedChildren'];
      return this.type === 'parameters' ? [null, ...actual] : actual;
    });
    try {
      expect(collectKnownIdentifiers(root)).toEqual(new Set(['Repo', 'run', 'self', 'value']));
      expect(resolveMethodScopeContext(root, source, 2, 15).enclosingFunction?.params.map(({ name }) => name))
        .toEqual(['self', 'value']);
    } finally {
      children.mockRestore();
      descendants.mockRestore();
    }
  });
});

it('does not count the interpolation as a reference outside its own string', async () => {
  const source = 'user = 1\nmessage = f"{user} {absent}"';
  await withAst(source, (root) => {
    const literal = findStringNodeAtOffset(root, source.indexOf('absent'))!;
    expect(collectKnownIdentifiers(root, literal)).toEqual(new Set(['user', 'message']));
    expect(collectKnownIdentifiers(root)).toContain('absent');
  });
});

it('finds string spans and unique dictionary keys from literals and subscript assignments', async () => {
  const source = 'data = {"host": 1}\ndata["port"] = 2\ndata["host"] = 3\nmessage = rf"Hi {name}"';
  await withAst(source, (root) => {
    expect(collectLocalDictKeys(root, 'data', source.length)).toEqual(['host', 'port']);
    expect(findStringNodeAtOffset(root, source.indexOf('Hi'))).toMatchObject({
      prefix: 'rf', quote: '"', contentText: 'Hi {name}',
    });
  });
});
