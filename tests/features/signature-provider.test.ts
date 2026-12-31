import { afterAll, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { SmartSignatureCompletionProvider } from '../../src/features/signature-provider.js';
import { createMockDocument, mockConfigValues } from '../__mocks__/vscode.js';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

describe('Smart Signatures, Overrides, Dict Keys & Context Snippets', () => {
  const provider = new SmartSignatureCompletionProvider(engine);
  const complete = (source: string, column?: number) => {
    const doc = createMockDocument(source);
    const row = source.split('\n').length - 1;
    return provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument, new vscode.Position(row, column ?? doc.lineAt(row).text.length),
    );
  };
  const labels = (list: vscode.CompletionList | undefined) =>
    list?.items.map(({ label }) => typeof label === 'string' ? label : label.label);

  it('omits an implicit receiver from a dunder suggestion under @staticmethod', async () => {
    const list = await complete('class Factory:\n    @staticmethod\n    def __repr');
    const repr = list?.items.find(({ label }) => typeof label !== 'string' && label.label === '__repr__');
    expect(repr?.label).toEqual({ label: '__repr__', description: '() -> str' });
    expect((repr?.insertText as vscode.SnippetString).value).toContain('__repr__() -> str:');
  });

  it('respects disabled and whitespace-only input without requesting a parse', async () => {
    const read = vi.spyOn(engine, 'readDocument');
    try {
      mockConfigValues.set('enableSmartSignatures', false);
      expect(await complete('def name')).toBeUndefined();
      mockConfigValues.delete('enableSmartSignatures');
      expect(await complete('    ')).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
    } finally {
      mockConfigValues.delete('enableSmartSignatures');
      read.mockRestore();
    }
  });

  it.each([
    ["data.get('", undefined],
    ['data = {"port": 1}\ndata.get("time', undefined],
    ['data = {"port": 1, "protocol": "http"}\ndata.get("por', ['port']],
    ['for z in users:', undefined],
    ['for ', undefined],
    ['unmatched_name', undefined],
    ['def ', ['function_name']],
    ['class ', ['ClassName', 'SubClass(Base)']],
  ])('returns only contextually valid suggestions for %j', async (source, expected) => {
    expect(labels(await complete(source, source.startsWith('for z') ? 5 : undefined))).toEqual(expected);
  });

  it.each([
    ['class Foo:', 0, 'class Foo'.length],
    ['class Foo(Base):', 0, 'class Foo'.length],
    ['def foo(a) -> None:', 0, 'def foo'.length],
    ['class A:\n    def run(self) -> None:', 1, '    def run'.length],
    ['class UserRepo:\n    pass\nuser_repo = UserRepo()', 2, 'user'.length],
  ])('does not re-offer templates while editing an inserted snippet %j', async (source, row, column) => {
    const doc = createMockDocument(source);
    const result = await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument, new vscode.Position(row, column),
    );
    expect(result).toBeUndefined();
  });

  it('filters nonmatching overrides and does not offer a second copy of an existing dunder', async () => {
    const source = 'class Base:\n    def run(self): pass\nclass Child(Base):\n    def __init__(self): pass\n    def __';
    const names = labels(await complete(source));
    expect(names).toContain('__repr__');
    expect(names).not.toContain('run');
    expect(names).not.toContain('__init__');
  });

  it('awaits contextual super inside async class methods and suppresses stale results', async () => {
    const source = 'class Factory:\n    @classmethod\n    async def work(cls, item):\n        super';
    const list = await complete(source);
    expect((list?.items[0]?.insertText as vscode.SnippetString).value).toBe('await super().work(item)$0');
    const doc = createMockDocument('def example');
    const task = provider.provideCompletionItems(doc as unknown as vscode.TextDocument, new vscode.Position(0, 11));
    doc.version++;
    expect(await task).toBeUndefined();
  });

  it('omits self on static methods and offers async context-manager hooks only in async definitions', async () => {
    const cases = [
      ['class Factory:\n    @staticmethod\n    def build', 2, 'build', 'build}(${2})'],
      ['class Factory:\n    async def __a', 1, '__aenter__', '__aenter__(self)'],
    ] as const;
    for (const [source, row, name, expected] of cases) {
      const doc = createMockDocument(source);
      const list = await provider.provideCompletionItems(
        doc as unknown as vscode.TextDocument, new vscode.Position(row, doc.lineAt(row).text.length),
      );
      const item = list?.items.find(({ label }) => typeof label === 'string' ? label === name : label.label === name);
      expect((item?.insertText as vscode.SnippetString).value).toContain(expected);
    }
    const sync = createMockDocument('class Factory:\n    def __a');
    const items = (await provider.provideCompletionItems(
      sync as unknown as vscode.TextDocument, new vscode.Position(1, sync.lineAt(1).text.length),
    ))?.items;
    expect(items?.map(({ label }) => typeof label === 'string' ? label : label.label)).not.toContain('__aenter__');
  });

  it('does not read the full document for unrelated quotes or spaces', async () => {
    const doc = createMockDocument('print("');
    const getText = vi.spyOn(doc, 'getText');
    expect(await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument, new vscode.Position(0, 7),
    )).toBeUndefined();
    expect(getText).not.toHaveBeenCalled();
  });

  it('auto-detects self, cls (@classmethod), and staticmethod receivers plus parent overrides', async () => {
    const source = [
      'class BaseRepo:',
      '    async def fetch_one(self, item_id: int, strict: bool = True) -> dict:',
      '        return {}',
      '',
      'class SqlRepo(BaseRepo):',
      '    def ',
    ].join('\n');

    const doc = createMockDocument(source);
    const list = await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument,
      new vscode.Position(5, 8),
    );
    expect(list?.isIncomplete).toBe(true);
    const items = list?.items;

    const labels = items?.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label,
    );
    expect(labels).toContain('fetch_one');
    expect(labels).toContain('__init__');

    const overrideItem = items?.find(
      (item) => (typeof item.label === 'string' ? item.label : item.label.label) === 'fetch_one',
    );
    expect((overrideItem?.insertText as vscode.SnippetString).value).toContain(
      'return await super().fetch_one(item_id, strict=strict)',
    );
    expect(overrideItem?.additionalTextEdits?.[0]?.newText).toBe('async ');
    const getSnippet = (name: string) => (items?.find((item) =>
      typeof item.label !== 'string' && item.label.label === name,
    )?.insertText as vscode.SnippetString).value;
    expect(getSnippet('__init__')).toContain('__init__(self${1})');
    expect(getSnippet('__repr__')).toContain('return "SqlRepo(${0})"');
  });

  it.each([
    ['self, value=1, /, optional=2, *, enabled, **kw', 'value, optional=optional, enabled=enabled, **kw'],
    ['self, value=1, *args: int, enabled, **kw', 'value, *args, enabled=enabled, **kw'],
  ])('forwards Python parameter kinds in both overrides and contextual super: %s', async (params, args) => {
    const base = `class Base:\n    def run(${params}):\n        pass\nclass Child(Base):\n`;
    const override = await provider.provideCompletionItems(
      createMockDocument(`${base}    def ru`) as unknown as vscode.TextDocument,
      new vscode.Position(4, 10),
    );
    expect(override?.items.map((item) => (item.insertText as vscode.SnippetString).value))
      .toContainEqual(expect.stringContaining(`super().run(${args})`));
    const contextual = await provider.provideCompletionItems(
      createMockDocument(`${base}    def run(${params}):\n        super`) as unknown as vscode.TextDocument,
      new vscode.Position(5, 13),
    );
    expect((contextual?.items[0]?.insertText as vscode.SnippetString).value).toBe(`super().run(${args})$0`);
  });

  it('uses cls receiver under @classmethod', async () => {
    const source = ['class Factory:', '    @classmethod', '    def build'].join('\n');
    const doc = createMockDocument(source);
    const list = await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument,
      new vscode.Position(2, '    def build'.length),
    );

    const firstSnippet = (list?.items[0]?.insertText as vscode.SnippetString).value;
    expect(firstSnippet).toContain('(cls${2:, args})');
  });

  it('suggests known local dictionary keys in bracket indexing and .get()', async () => {
    const source = [
      'settings = {"host": "localhost", "port": 5432}',
      'settings["timeout"] = 30',
      'val = settings["',
    ].join('\n');

    const doc = createMockDocument(source);
    const list = await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument,
      new vscode.Position(2, 'val = settings["'.length),
    );

    const keys = list?.items.map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label,
    );
    expect(keys).toEqual(['host', 'port', 'timeout']);
  });

  it('expands contextual super() with current method parameters and smart class instance names', async () => {
    const source = [
      'class OrderValidator:',
      '    pass',
      '',
      'class CustomService(OrderValidator):',
      '    def process(self, order_id: str, retry: int = 3):',
      '        super',
    ].join('\n');

    const doc = createMockDocument(source);
    const superList = await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument,
      new vscode.Position(5, '        super'.length),
    );
    const superSnippet = (superList?.items[0]?.insertText as vscode.SnippetString).value;
    expect(superSnippet).toBe('super().process(order_id, retry=retry)$0');

    // Smart instance naming at module level
    const instSource = 'class OrderValidator:\n    pass\n\norder_v';
    const instDoc = createMockDocument(instSource);
    const instList = await provider.provideCompletionItems(
      instDoc as unknown as vscode.TextDocument,
      new vscode.Position(3, 'order_v'.length),
    );
    expect((instList?.items[0]?.insertText as vscode.SnippetString).value).toBe(
      '${1:order_validator} = OrderValidator(${2})$0',
    );
  });
});
