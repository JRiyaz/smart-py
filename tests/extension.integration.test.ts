import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Position, Range } from 'vscode';
import type { CancellationToken, CodeActionContext, CompletionItem, TextDocument } from 'vscode';
import { activate, deactivate } from '../src/extension.js';
import { sharedAstEngine } from '../src/core/parser.js';
import {
  appliedWorkspaceEdits, codeActionProviders, commands, completionProviders, createMockDocument,
  createMockEditor, createMockExtensionContext, defaultTypeCalls, diagnosticCollections, languages, mockConfigValues,
  mockDecorations, mockInstalledExtensions, mockWorkspaceFiles, shownMessages, showMockEditors, startedDebugSessions, workspace,
} from './__mocks__/vscode.js';
import type { WorkspaceEdit } from './__mocks__/vscode.js';

const SCHEME = 'vscode-notebook-cell';
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execFile = ((cmd: string, ...rest: unknown[]) => cmd === 'uv'
    ? (rest.at(-1) as (error: null, stdout: string) => void)(null, '/cache/uv/bin/python\n')
    : Reflect.apply(actual.execFile, actual, [cmd, ...rest])) as typeof actual.execFile;
  return { ...actual, execFile };
});
const token = { isCancellationRequested: false } as CancellationToken;
const context: CodeActionContext = { diagnostics: [], only: undefined, triggerKind: 1 };
let documentId = 0;

function documentAt(marked: string, scheme = SCHEME) {
  const offset = marked.indexOf('|');
  if (offset < 0) throw new Error('Expected a cursor marker');
  const source = marked.replace('|', '');
  const doc = createMockDocument(source, `${scheme}:///integration-${documentId++}${scheme === SCHEME ? '.ipynb#1' : '.py'}`);
  return { doc, position: doc.positionAt(offset), textDocument: doc as unknown as TextDocument };
}

async function completions(marked: string, trigger: string, scheme?: string): Promise<CompletionItem[]> {
  const { textDocument, position } = documentAt(marked, scheme);
  const registration = [...completionProviders].find(({ selector, triggers }) =>
    triggers.includes(trigger) && languages.match(selector, textDocument),
  );
  expect(registration).toBeDefined();
  const result = await registration?.provider.provideCompletionItems(textDocument, new Position(position.line, position.character), token, {
    triggerCharacter: trigger, triggerKind: 1,
  });
  return Array.isArray(result) ? result : result?.items ?? [];
}

function snippet(item: CompletionItem): string | undefined {
  return typeof item.insertText === 'string' ? item.insertText : item.insertText?.value;
}

async function actionEdits(marked: string, title: string, selectToEnd = false) {
  const { doc, textDocument, position } = documentAt(marked);
  const registration = [...codeActionProviders].find(({ selector }) => languages.match(selector, textDocument));
  expect(registration).toBeDefined();
  const end = selectToEnd ? doc.positionAt(doc.getText().length) : position;
  const range = new Range(position.line, position.character, end.line, end.character);
  const result = await registration?.provider.provideCodeActions(textDocument, range, context, token);
  const action = result?.find((candidate) => candidate.title === title && 'edit' in candidate);
  expect(action, `Expected code action: ${title}`).toBeDefined();
  return (action as unknown as { edit: WorkspaceEdit }).edit.edits.map((edit) => {
    expect(edit.uri).toBe(doc.uri);
    return edit.text;
  });
}

function focus(marked: string) {
  const { doc, position } = documentAt(marked);
  const editor = createMockEditor(doc, position);
  showMockEditors(editor);
  return editor;
}

it('keeps one matching test file for every core and feature module', async () => {
  for (const scope of ['core', 'features']) {
    const [modules, tests] = await Promise.all(['src', 'tests'].map((root) =>
      readdir(path.join(root, scope), { recursive: true }),
    ));
    expect(tests?.filter((file) => file.endsWith('.test.ts')).sort()).toEqual(
      modules?.filter((file) => file.endsWith('.ts')).map((file) => file.replace(/\.ts$/, '.test.ts')).sort(),
    );
  }
});

describe('activated extension with the real WASM parser and a simulated VS Code host', () => {
  const host = createMockExtensionContext();

  beforeEach(async () => {
    await activate(host);
  });

  afterEach(() => {
    for (const disposable of host.subscriptions.splice(0).reverse()) disposable.dispose();
    showMockEditors();
    mockConfigValues.clear();
    appliedWorkspaceEdits.length = 0;
    defaultTypeCalls.length = 0;
  });

  it('evicts closed Python documents and disposes the parser on deactivation', async () => {
    const parser = await sharedAstEngine.ensureParser();
    const parse = vi.spyOn(parser, 'parse');
    const { doc } = documentAt('value = 1|');
    const uri = doc.uri.toString();
    const source = doc.getText();
    const read = () => sharedAstEngine.readDocument(uri, 1, source, (tree) => tree.rootNode.text);
    try {
      expect(await read()).toBe(source);
      await read();
      workspace.emitDidCloseTextDocument({ ...doc, languageId: 'plaintext' });
      await read();
      expect(parse).toHaveBeenCalledOnce();
      workspace.emitDidCloseTextDocument(doc);
      await read();
      expect(parse).toHaveBeenCalledTimes(2);
      deactivate();
      expect(await sharedAstEngine.ensureParser()).not.toBe(parser);
    } finally {
      parse.mockRestore();
    }
  });

  it('routes Python files, untitled documents, and notebook cells to both completion providers and code actions', async () => {
    const registered = [...completionProviders, ...codeActionProviders];
    expect(registered).toHaveLength(3);
    for (const { selector } of registered) {
      for (const scheme of ['file', 'untitled', SCHEME]) {
        expect(languages.match(selector, documentAt('value|', scheme).textDocument)).toBeGreaterThan(0);
      }
      expect(languages.match(selector, { ...documentAt('|').textDocument, languageId: 'markdown' })).toBe(0);
    }

    const postfix = await completions('users.|', '.');
    expect(postfix.map((item) => item.filterText)).toEqual(expect.arrayContaining([
      'print', 'return', 'if', 'nn', 'none', 'not', 'len', 'for', 'enum', 'var', 'try', 'await', 'isinst',
    ]));
    expect(postfix.filter((item) => item.filterText === 'return').map(snippet)).toEqual(['return users$0']);
    expect(postfix.find((item) => item.filterText === 'for')?.additionalTextEdits).toHaveLength(1);
    expect((await completions('data = {"host": 1}\ndata["|', '"'))[0]?.insertText).toBe('host');
  });

  it('offers signatures, overrides, and context-aware class, loop, main, and super snippets', async () => {
    const overrides = (await completions('class Base:\n    def run(self, value):\n        pass\nclass Child(Base):\n    def |', ' '))
      .map(snippet);
    expect(overrides).toEqual(expect.arrayContaining([
      expect.stringContaining('super().run(value)'), expect.stringContaining('__init__(self'),
    ]));
    const scenarios = [
      ['def |', 'function_name'],
      ['class |', '__init__'],
      ['main|', 'if __name__ == "__main__"'],
      ['class Repo:\n    pass\nrepo|', 'Repo('],
      ['for u| in users:', 'user'],
      ['class Repo:\n    def run(self, value):\n        super|', 'super().run(value)'],
    ];
    for (const [source, expected] of scenarios) {
      expect((await completions(source!, ' ')).map(snippet)).toContainEqual(expect.stringContaining(expected!));
    }
  });

  it('does not re-offer class and function templates while editing an inserted snippet', async () => {
    for (const source of ['class Foo|:', 'class Foo|(Base):', 'def foo|(a) -> None:', 'class A:\n    def run|(self) -> None:']) {
      expect(await completions(source, ' '), source).toEqual([]);
    }
  });

  it('uses the first implementation in Python method resolution order when generating an override', async () => {
    const source = [
      'class A:', '    def run(self, value): pass',
      'class B(A): pass',
      'class C:', '    def run(self, left, right): pass',
      'class D(B, C):', '    def ru|',
    ].join('\n');
    const override = (await completions(source, ' ')).find((item) => item.detail?.startsWith('Override '));
    expect(override?.detail).toContain('A.run(self, value)');
    expect(snippet(override!)).toContain('super().run(value)');
  });

  it('does not suggest dictionary keys from an unrelated function in the same cell', async () => {
    const source = [
      'def first():', '    settings = {"first": 1}',
      'def second():', '    settings = {"second": 1}', '    return settings["|',
    ].join('\n');
    expect((await completions(source, '"')).map(({ insertText }) => insertText)).toEqual(['second']);
  });

  it.each([
    ['class Repo:\n    def __init__|(self, host):\n        pass', "Assign field 'self.host = host'", 'self.host = host'],
    ['value = "|hello"', 'Cycle string quotes to """..."""', '"""hello"""'],
    ['|work()\nfinish()', 'Surround with if', 'if ${1:condition}:'],
    ['|work()\nfinish()', 'Surround with try/except', 'except ${1:Exception}:'],
    ['|work()\nfinish()', 'Surround with context manager', 'as ${2:resource}:'],
    ['if ready:\n    |work()', 'Unwrap if block', 'work()'],
    ['i|f ready:\n    work()\nelse:\n    rest()', 'Invert if', 'not ready:\n    rest()\nelse:\n    work()'],
    ['msg = "|Hello {}".format(name)', 'Convert to f-string', 'f"Hello {name}"'],
    ['msg = "|Hello %s" % (name,)', 'Convert to f-string', 'f"Hello {name!s}"'],
    ['class Repo:\n    def run(self):\n        self.|load(path, retries=3)', "Create method 'load'", 'def load(self, path, *, retries):'],
    ['|f = lambda a: a + 1', 'Convert lambda to def', 'def f(a):\n    return a + 1'],
    ['|def f(a):\n    return a + 1', 'Convert def to lambda', 'f = lambda a: a + 1'],
    ['class A:\n    |def f(self):\n        pass', 'Convert to static method', '@staticmethod'],
    ['class A:\n    @staticmethod\n    |def f(x):\n        pass', 'Convert to class method', 'def f(cls, '],
    ['out = []\n|for x in xs:\n    out.append(x)', 'Convert for loop to list comprehension', 'out = [x for x in xs]'],
    ['|out = [x for x in xs]', 'Convert list comprehension to for loop', 'out.append(x)'],
    ['|if x == 1:\n    a()\nelif x == 2:\n    b()', 'Convert if/elif chain to match', 'match x:'],
    ['|a = b = f()', 'Split chained assignment', 'a = f()\nb = a'],
    ['|a, b = 1, 2', 'Split tuple assignment', 'a = 1\nb = 2'],
    ['|a = 1\nb = a', 'Join assignments into chained assignment', 'a = b = 1'],
    ['|a = 1\nb = 2', 'Join assignments into tuple assignment', 'a, b = 1, 2'],
    ['print(a, |b)',     'Split into one item per line', '(\n    a,\n    b,\n)'],
        ['print(\n    a,\n    |b,\n)', 'Join items onto one line', '(a, b)'],
    ['cfg = |dict(a=1)', 'Convert dict() call to literal', '{"a": 1}'],
    ['cfg = |{"a": 1}', 'Convert dict literal to dict() call', 'dict(a=1)'],
  ])('wires the notebook action for %j', async (source, title, expected) => {
    expect(await actionEdits(source, title, title.startsWith('Surround'))).toEqual([expect.stringContaining(expected)]);
  });

  it('offers Introduce Variable for a selected expression through the registered notebook provider', async () => {
    expect(await actionEdits('def read():\n    return |load_config()', 'Introduce variable', true))
      .toEqual(['    ${1:config} = load_config()\n    return $1$0']);
  });

  it('offers Extract Method for selected statements through the registered notebook provider', async () => {
    expect(await actionEdits('def run(a):\n    |total = a + 1\n    print(total)', 'Extract function', true))
      .toEqual([expect.stringContaining('def $1(a):')]);
  });

  it('runs the editing commands and both sibling selection commands in a notebook cell', async () => {
    const header = focus('if ready|');
    await commands.executeCommand('smartPy.completeStatement');
    expect(header.edits[0]?.newText).toBe('if ready:\n    ');
    await commands.executeCommand('smartPy.onEnterKey');
    expect(defaultTypeCalls).toEqual([{ text: '\n' }]);

    for (const command of ['smartPy.onEnterKey', 'smartPy.splitStringLine']) {
      const string = focus('value = "hello |world"');
      await commands.executeCommand(command);
      expect(string.edits[0]?.newText).toBe('(\n    "hello "\n    "world"\n)');
    }

    const args = focus('send(fi|rst, second)');
    const selected = () => args.document.getText().slice(
      args.document.offsetAt(args.selection.start), args.document.offsetAt(args.selection.end),
    );
    await commands.executeCommand('smartPy.selectNextSyntaxSibling');
    expect(selected()).toBe('second');
    await commands.executeCommand('smartPy.selectPreviousSyntaxSibling');
    expect(selected()).toBe('first');

    const moving = focus('a = 1\nb = |2');
    await commands.executeCommand('smartPy.moveStatementUp');
    expect(moving.edits.map(({ newText }) => newText)).toEqual(['b = 2\na = 1']);
    expect(moving.selection.start.line).toBe(0);
    await commands.executeCommand('smartPy.moveStatementDown');
    expect(moving.edits).toHaveLength(2);
  });

  it('generates a pytest skeleton for the function under the cursor through the registered command', async () => {
    const { doc, position } = documentAt('def lo|ad():\n    pass', 'file');
    showMockEditors(createMockEditor(doc, position));
    const originalFolder = workspace.getWorkspaceFolder;
    workspace.getWorkspaceFolder = () => ({ uri: { fsPath: path.sep } });
    const apply = vi.spyOn(workspace, 'applyEdit').mockImplementation(async (edit) => {
      mockWorkspaceFiles.set(path.join(path.sep, 'tests', 'test_test.py'), createMockDocument(edit.edits[0]!.text));
      return true;
    });
    try {
      await commands.executeCommand('smartPy.generatePytestSkeleton');
      expect((apply.mock.calls[0]?.[0] as unknown as WorkspaceEdit).edits.map(({ text }) => text))
        .toEqual(['from test import load\n\n\ndef test_load():\n    raise NotImplementedError\n']);
    } finally {
      workspace.getWorkspaceFolder = originalFolder;
      apply.mockRestore();
      mockWorkspaceFiles.clear();
    }
  });

  it('runs the built-in complexity check on demand only and highlights the function name', async () => {
    const editor = focus('|def busy(a, b):\n    if a:\n        if b:\n            return 1\n    return 0');
    expect(diagnosticCollections.at(-1)?.entries.size).toBe(0);
    await workspace.getConfiguration('smartPy.quality').update('maxCognitiveComplexity', 2);
    await commands.executeCommand('smartPy.quality.complexity');
    const [issue] = diagnosticCollections.at(-1)!.get(editor.document.uri)!;
    expect(issue).toMatchObject({ code: 'PCL-COGNITIVE', range: { start: { line: 0, character: 4 }, end: { line: 0, character: 8 } } });
    expect(issue?.message).toContain('Recommended:');
    await commands.executeCommand('smartPy.quality.clear');
    expect(diagnosticCollections.at(-1)?.entries.size).toBe(0);
  });

  it('offers to install Ruff on startup when it is missing', async () => {
    mockInstalledExtensions.delete('charliermarsh.ruff');
    shownMessages.length = 0;
    try {
      await activate(createMockExtensionContext());
      expect(shownMessages.some((m) => m.text.includes('Ruff extension is not installed'))).toBe(true);
    } finally {
      mockInstalledExtensions.add('charliermarsh.ruff');
    }
  });

  it('starts Run Py and Debug Py sessions from the configured environment', async () => {
    showMockEditors(createMockEditor(createMockDocument('print(1)'), new Position(0, 0)));
    await workspace.getConfiguration('smartPy').update('run.environment', 'uv');
    await commands.executeCommand('smartPy.runCurrentFile');
    expect(startedDebugSessions.pop()?.config).toMatchObject({ type: 'debugpy', noDebug: true, python: '/cache/uv/bin/python' });
  });

  it('publishes docstring hints and quick fixes through the registered notebook providers', async () => {
    const marked = [
      'def read(path: str, li|mit: int):',
      '    """Read data.',
      '    Args:',
      '        path (bytes): Input path.',
      '    """',
      '    return path',
    ].join('\n');
    const { doc } = documentAt(marked);
    workspace.emitDidOpenTextDocument(doc);
    const collection = diagnosticCollections.findLast(({ name }) => name === 'smart-py-docstrings')!;
    expect(collection.get(doc.uri)).toBeUndefined();
    await workspace.getConfiguration('smartPy').update('enableDocstringHints', true);
    workspace.emitDidOpenTextDocument(doc);
    await vi.waitFor(() => {
      expect(collection.get(doc.uri)?.map(({ message, severity }) => [message, severity])).toEqual([
        [expect.stringContaining("differs from the signature type 'str'"), 3],
        ["Add 'limit' to the docstring.", 3],
      ]);
    });
    expect(await actionEdits(marked, "Add 'limit' to docstring")).toEqual([expect.stringContaining('limit (int): Describe limit.')]);
    expect(await actionEdits(marked.replace('li|mit', 'limit').replace('path:', 'pa|th:'), "Update docstring type for 'path'"))
      .toEqual(['str']);
    expect(await actionEdits('def read(pa|th: str):\n    return path', 'Create docstring with all parameters'))
      .toEqual([expect.stringContaining('path (str): Describe path.')]);
  });

  it('wires the opt-in auto f-string listener and independently toggles both color features', async () => {
    const config = workspace.getConfiguration('smartPy');
    const { doc, position } = documentAt('user = "Ada"\nmsg = "Hello {user}|"');
    const change = {
      document: doc,
      contentChanges: [{ range: new Range(position.line, position.character, position.line, position.character), text: '"' }],
    };
    await workspace.emitDidChangeTextDocument(change);
    expect(appliedWorkspaceEdits).toHaveLength(0);
    await config.update('enableAutoFString', true);
    await workspace.emitDidChangeTextDocument(change);
    expect(appliedWorkspaceEdits[0]?.edits[0]).toMatchObject({ text: 'f', uri: doc.uri });

    const editor = focus('"""Notebook |docs"""\nx = """not docs"""');
    const workbench = workspace.getConfiguration('workbench');
    const colorSettings = () => workbench.inspect<Record<string, string>>('colorCustomizations').globalValue;
    const original = { 'debugConsole.errorForeground': '#ff0000', 'editor.background': '#123456' };
    await workbench.update('colorCustomizations', original);
    expect(editor.decorations.size).toBe(0);
    await config.update('enableDocstringColors', true);
    await vi.waitFor(() => {
      expect([...mockDecorations][0]?.options).toEqual({ color: '#5F826B', fontStyle: 'italic' });
      expect([...editor.decorations.values()][0]).toHaveLength(1);
    });
    expect(colorSettings()).toEqual(original);
    await config.update('enableDebugConsoleColors', true);
    await vi.waitFor(() => expect(colorSettings()).toMatchObject({
      'debugConsole.errorForeground': '#bbbbbb', 'debugConsoleInputIcon.foreground': '#3399ff',
    }));
    await config.update('enableDocstringColors', false);
    expect(editor.decorations.size).toBe(0);
    expect(colorSettings()?.['debugConsole.errorForeground']).toBe('#bbbbbb');
    await config.update('enableDebugConsoleColors', false);
    await vi.waitFor(() => expect(colorSettings()).toEqual(original));

    const root = workspace.getConfiguration('');
    await config.update('settings.security', true);
    await vi.waitFor(() => expect(root.inspect('security.workspace.trust.untrustedFiles').globalValue).toBe('open'));
    await config.update('settings.security', false);
    await vi.waitFor(() => expect(root.inspect('security.workspace.trust.untrustedFiles').globalValue).toBeUndefined());
  });
});
