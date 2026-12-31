import { afterAll, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { PyCharmLiteCodeActionProvider, planInitFieldAssignments } from '../../src/features/code-actions.js';
import { createMockDocument, createMockEditor, mockConfigValues, showMockEditors, type WorkspaceEdit } from '../__mocks__/vscode.js';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

it('declines quick fixes when parsing is unavailable or the request goes stale', async () => {
  const source = 'class Repo:\n    def __init__(self, path):\n        pass';
  const doc = createMockDocument(source);
  const range = new vscode.Range(1, 10, 1, 10);
  const provider = new PyCharmLiteCodeActionProvider(engine);
  const parse = vi.spyOn(engine, 'parseTransient').mockResolvedValueOnce(null);
  try {
    expect(await planInitFieldAssignments(engine, source, 1, 10)).toBeNull();
    const request = provider.provideCodeActions(doc as unknown as vscode.TextDocument, range);
    doc.version++;
    expect(await request).toBeUndefined();
  } finally {
    parse.mockRestore();
  }
});

it.each(['\n', '\r\n'])('inserts constructor fields after a docstring without a final newline (%j)', async (eol) => {
  const source = ['class Repo:', '    def __init__(self, path):', '        """Keep this."""'].join(eol);
  const doc = createMockDocument(source);
  const actions = await new PyCharmLiteCodeActionProvider(engine).provideCodeActions(
    doc as unknown as vscode.TextDocument, new vscode.Range(1, 13, 1, 13),
  );
  const edit = actions?.find(({ isPreferred }) => isPreferred)?.edit as unknown as WorkspaceEdit;
  expect(edit.edits).toEqual([{
    uri: doc.uri, position: doc.positionAt(source.length), text: `${eol}        self.path = path`,
  }]);
});

it.each([
  ['value = 1', undefined],
  ["value = 'a'", 'Cycle string quotes to "..."'],
  ["value = '''a\nb'''", 'Cycle string quotes to """..."""'],
  ['value = """a\nb"""', "Cycle string quotes to '''...'''"],
  ['value = r\'a " b\'', undefined],
])('offers only safe quote rewrites for %j', async (source, title) => {
  const doc = createMockDocument(source) as unknown as vscode.TextDocument;
  const actions = await new PyCharmLiteCodeActionProvider(engine).provideCodeActions(doc, new vscode.Range(0, 9, 0, 9));
  expect(actions?.[0]?.title).toBe(title);
});

it.each([
  [false, 4, '\t'],
  [true, 2, '  '],
  [true, 0, '    '],
] as const)('surrounds CRLF selections using editor options %j and %j', async (insertSpaces, tabSize, indent) => {
  const doc = createMockDocument('work()\r\nfinish()');
  const editor = createMockEditor(doc);
  editor.options.insertSpaces = insertSpaces;
  editor.options.tabSize = tabSize;
  showMockEditors(editor);
  try {
    const actions = await new PyCharmLiteCodeActionProvider(engine).provideCodeActions(
      doc as unknown as vscode.TextDocument, new vscode.Range(0, 0, 1, 8),
    );
    const edit = actions?.find(({ title }) => title === 'Surround with if')?.edit as unknown as WorkspaceEdit;
    expect(edit.edits[0]?.text).toBe(`if \${1:condition}:\r\n${indent}work()\r\n${indent}finish()$0`);
  } finally {
    showMockEditors();
  }
});

it('generates missing self.x = x assignments and replaces pass in __init__', async () => {
  const source = [
    'class Connection:',
    '    def __init__(self, host: str, port: int = 8080, *args):',
    '        pass',
  ].join('\n');

  const plan = await planInitFieldAssignments(engine, source, 1, 15);
  expect(plan).not.toBeNull();
  expect(plan?.unassignedNames).toEqual(['host', 'port']);
  expect(plan?.replacePassRow).toBe(2);
  expect((await planInitFieldAssignments(engine, source.replaceAll('host', 'user'), 1, 15))?.unassignedNames)
    .toEqual(['user', 'port']);

  const actionProvider = new PyCharmLiteCodeActionProvider(engine);
  const doc = createMockDocument(source);
  const actions = await actionProvider.provideCodeActions(
    doc as unknown as vscode.TextDocument,
    new vscode.Range(1, 10, 1, 10),
  );
  expect(actions?.[0]?.title).toContain('Initialize 2 fields');
});

it('inserts assignments after a docstring and preserves manually initialized fields', async () => {
  const source = 'class Repo:\n    def __init__(this, host, port, _):\n        """Keep this."""\n        this.host = host';
  const document = createMockDocument(source);
  const actions = await new PyCharmLiteCodeActionProvider(engine).provideCodeActions(
    document as unknown as vscode.TextDocument, new vscode.Range(1, 10, 1, 10),
  );
  const assignment = actions?.find((action) => action.isPreferred);
  const edit = assignment?.edit as unknown as WorkspaceEdit;
  expect(edit.edits).toEqual([{
    uri: document.uri, position: new vscode.Position(3, 0), text: '        this.port = port\n',
  }]);
  expect(await planInitFieldAssignments(engine, source.replace(', port', ''), 1, 10,
    document.uri.toString(), 2)).toBeNull();
});

it('skips disabled or cancelled requests without reading the full document', async () => {
  const doc = createMockDocument('value = "hello"');
  const getText = vi.spyOn(doc, 'getText');
  const provider = new PyCharmLiteCodeActionProvider(engine);
  const range = new vscode.Range(0, 10, 0, 10);
  try {
    mockConfigValues.set('enableCodeActions', false);
    expect(await provider.provideCodeActions(doc as unknown as vscode.TextDocument, range)).toBeUndefined();
    mockConfigValues.clear();
    expect(await provider.provideCodeActions(doc as unknown as vscode.TextDocument, range, undefined,
      { isCancellationRequested: true } as vscode.CancellationToken)).toBeUndefined();
    expect(getText).not.toHaveBeenCalled();
  } finally {
    mockConfigValues.clear();
  }
});

it('omits method-kind conversions when their setting is off', async () => {
  const doc = createMockDocument('class A:\n    def f(self):\n        pass');
  const provider = new PyCharmLiteCodeActionProvider(engine);
  const range = new vscode.Range(1, 6, 1, 6);
  const titlesOf = async () => (await provider.provideCodeActions(doc as unknown as vscode.TextDocument, range))
    ?.map((action) => action.title) ?? [];
  try {
    expect(await titlesOf()).toContain('Convert to static method');
    mockConfigValues.set('enableMethodKindConversion', false);
    expect(await titlesOf()).not.toContain('Convert to static method');
  } finally {
    mockConfigValues.clear();
  }
});

it('returns applicable notebook edits from the shared code-action provider', async () => {
  const source = 'print("Hello, %s" % (name,))';
  const doc = createMockDocument(source, 'vscode-notebook-cell:///example.ipynb#1');
  const provider = new PyCharmLiteCodeActionProvider(engine);
  const actions = await provider.provideCodeActions(
    doc as unknown as vscode.TextDocument, new vscode.Range(0, 8, 0, 8),
  );
  const action = actions?.find((candidate) => candidate.title === 'Convert to f-string');
  const edit = action?.edit as unknown as vscode.WorkspaceEdit & { edits: Array<{ uri: unknown; text: string }> };
  expect(edit.edits[0]).toMatchObject({ uri: doc.uri, text: 'f"Hello, {name!s}"' });
});

it('honors VS Code action kind filters when a constructor offers both a quick fix and a rewrite', async () => {
  const source = 'class Repo:\n    def __init__(self, path):\n        """Constructor docs."""\n        print(path)';
  const doc = createMockDocument(source) as unknown as vscode.TextDocument;
  const provider = new PyCharmLiteCodeActionProvider(engine);
  const range = new vscode.Range(2, 15, 2, 15);
  const actionsFor = (only: vscode.CodeActionKind) => provider.provideCodeActions(
    doc, range, { diagnostics: [], only, triggerKind: 1 },
  );
  expect((await actionsFor(vscode.CodeActionKind.QuickFix))?.map((action) => action.title))
    .toEqual(["Assign field 'self.path = path'"]);
  expect((await actionsFor(vscode.CodeActionKind.RefactorRewrite))?.map((action) => action.title))
    .toEqual(["Cycle string quotes to '...'"]);
});
