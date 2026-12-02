import { afterAll, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { Tree } from 'web-tree-sitter';
import { extractPostfixTarget } from '../src/core/ast-utils.js';
import { PythonAstEngine, sharedAstEngine } from '../src/core/parser.js';
import { planCompleteStatement } from '../src/core/statement-utils.js';
import {
  cyclePythonQuotes,
  inferLoopVariableName,
  inferVariableName,
} from '../src/core/text-utils.js';
import {
  planAutoFStringUpgrade,
  registerAutoFStringListener,
} from '../src/features/auto-fstring.js';
import { PyCharmLiteCodeActionProvider, planInitFieldAssignments } from '../src/features/code-actions.js';
import {
  planSplitStringAtOffset,
  registerSmartCommands,
} from '../src/features/commands.js';
import { activate } from '../src/extension.js';
import { PostfixCompletionProvider, planPostfixTemplates } from '../src/features/postfix-provider.js';
import { SmartSignatureCompletionProvider } from '../src/features/signature-provider.js';
import {
  appliedWorkspaceEdits,
  createMockDocument,
  defaultTypeCalls,
  mockConfigValues,
} from './__mocks__/vscode.js';

const engine = new PythonAstEngine();

afterAll(() => {
  engine.dispose();
});

it('registers both completion providers and code actions for Python notebook cells', async () => {
  const completions = vi.spyOn(vscode.languages, 'registerCompletionItemProvider');
  const actions = vi.spyOn(vscode.languages, 'registerCodeActionsProvider');
  const subscriptions: vscode.Disposable[] = [];
  try {
    await activate({
      subscriptions,
      extensionUri: vscode.Uri.file(process.cwd()),
      globalState: { get: () => undefined },
    } as unknown as vscode.ExtensionContext);
    for (const selector of [
      ...completions.mock.calls.map(([selector]) => selector),
      ...actions.mock.calls.map(([selector]) => selector),
    ]) {
      expect(selector).toEqual([
        { language: 'python', scheme: 'file' },
        { language: 'python', scheme: 'untitled' },
        { language: 'python', scheme: 'vscode-notebook-cell' },
      ]);
    }
    expect(completions).toHaveBeenCalledTimes(2);
    expect(actions).toHaveBeenCalledTimes(1);
    const cell = createMockDocument('data = {"host": 1}\ndata["', 'vscode-notebook-cell:///example.ipynb#1');
    const provider = new SmartSignatureCompletionProvider(engine);
    const list = await provider.provideCompletionItems(cell as unknown as vscode.TextDocument, new vscode.Position(1, 6));
    expect(list?.items[0]?.insertText).toBe('host');
  } finally {
    await Promise.allSettled([sharedAstEngine.ensureParser()]);
    subscriptions.forEach((disposable) => disposable.dispose());
    completions.mockRestore();
    actions.mockRestore();
  }
});

it('reads concurrent document versions without invalidating trees or changing incremental parse results', async () => {
  const uri = 'vscode-notebook-cell:///example.ipynb#2';
  const read = (tree: Tree) => {
    const tail = tree.rootNode.lastNamedChild;
    return [tree.rootNode.toString(), tail?.startPosition, tail?.text];
  };
  const before = 'msg = "🙂"\r\nvalue = (1 + 2)';
  const after = 'msg = "🙃"\r\n# note\r\nvalue = {"id": 2}';
  const [first, second, older] = await Promise.all([
    engine.readDocument(uri, 1, before, read),
    engine.readDocument(uri, 2, after, read),
    engine.readDocument(uri, 1, before, read),
  ]);
  const fresh = await engine.parseTransient(after);
  try {
    expect(first?.[2]).toBe('value = (1 + 2)');
    expect(older).toEqual(first);
    expect(second).toEqual(read(fresh!));
  } finally {
    fresh?.delete();
    engine.evictDocument(uri);
  }
});

describe('Postfix Completions (Tree-sitter AST)', () => {
  it('wraps standalone expressions in print(), return, if, nn, for, and var', async () => {
    const code = 'def run(active_users):\n    active_users.pr';
    const target = await extractPostfixTarget(engine, code, 1, '    active_users.pr'.length);
    expect(target).not.toBeNull();
    expect(target?.exprText).toBe('active_users');
    expect(target?.isStandaloneStatement).toBe(true);

    const planned = planPostfixTemplates(target!);
    expect(planned).toHaveLength(1);
    expect(planned[0]?.snippet).toBe('print(active_users)$0');
  });

  it('handles reserved Python keyword triggers like .return, .if, and .for cleanly', async () => {
    const code = 'def compute(x, y):\n    calculate_total(x, y).return';
    const lineLen = '    calculate_total(x, y).return'.length;
    const target = await extractPostfixTarget(engine, code, 1, lineLen);
    expect(target?.exprText).toBe('calculate_total(x, y)');

    const planned = planPostfixTemplates(target!);
    expect(planned[0]?.snippet).toBe('return calculate_total(x, y)$0');
  });

  it('infers singular loop variable for .for and smart variable name for .var', async () => {
    const forCode = 'order_categories.for';
    const forTarget = await extractPostfixTarget(engine, forCode, 0, forCode.length);
    const forPlanned = planPostfixTemplates(forTarget!);
    expect(forPlanned[0]?.snippet).toBe('for ${1:category} in order_categories:\n\t${0:pass}');

    const varCode = 'UserAccountService(db).var';
    const varTarget = await extractPostfixTarget(engine, varCode, 0, varCode.length);
    const varPlanned = planPostfixTemplates(varTarget!);
    expect(varPlanned[0]?.snippet).toBe('${1:user_account_service} = UserAccountService(db)$0');
  });

  it('restricts inline expressions to expression-safe templates and parenthesizes compound .not', async () => {
    const inlineCode = 'flag = (a and b).not';
    const target = await extractPostfixTarget(engine, inlineCode, 0, inlineCode.length);
    expect(target?.isStandaloneStatement).toBe(false);

    // Strip parens test: `a > b` without parens would bind differently, check `(a and b)` or `x.not`
    const planned = planPostfixTemplates(target!);
    expect(planned.map((p) => p.key)).toEqual(['not']);

    // Verify PostfixCompletionProvider generates valid single-line post-dot range + additionalTextEdits
    const provider = new PostfixCompletionProvider(engine);
    const doc = createMockDocument('    items[0].len');
    const list = await provider.provideCompletionItems(
      doc as unknown as vscode.TextDocument,
      new vscode.Position(0, '    items[0].len'.length),
    );
    expect(list?.isIncomplete).toBe(false);
    expect(list?.items).toHaveLength(1);
    expect(list?.items[0]?.filterText).toBe('len');
    expect((list?.items[0]?.range as vscode.Range | undefined)?.start.character).toBe(
      '    items[0].'.length,
    );
    expect(list?.items[0]?.additionalTextEdits?.[0]?.range.end.character).toBe('    items[0].'.length);
    expect((list?.items[0]?.insertText as vscode.SnippetString).value).toBe('len(items[0])$0');

    // Verify dict/brace expressions escape `}` for SnippetString
    const dictDoc = createMockDocument('{"id": 1}.print');
    const dictList = await provider.provideCompletionItems(
      dictDoc as unknown as vscode.TextDocument,
      new vscode.Position(0, '{"id": 1}.print'.length),
    );
    expect((dictList?.items[0]?.insertText as vscode.SnippetString).value).toBe(
      'print({"id": 1\\})$0',
    );

    // Verify postfix items sort AFTER Pyright/BasedPyright suggestions and keep uniform Snippet icon
    const dotDoc = createMockDocument('    self.li.');
    const dotList = await provider.provideCompletionItems(
      dotDoc as unknown as vscode.TextDocument,
      new vscode.Position(0, '    self.li.'.length),
    );
    expect(dotList?.items.map((item) => item.filterText)).toEqual(expect.arrayContaining(['return', 'nn', 'notnull']));
    expect(dotList?.items.map((item) => item.filterText)).not.toContain('ret');
    for (const item of dotList?.items ?? []) {
      expect(item.kind).toBe(vscode.CompletionItemKind.Snippet);
      expect((item.sortText ?? '') > '11.9999.__zzzz__').toBe(true);
      expect((item.sortText ?? '') > 'z_method').toBe(true);
    }
  });

  it.each(['re', 'ret', 'return'])('offers one return snippet for .%s', async (prefix) => {
    const text = `value.${prefix}`;
    const list = await new PostfixCompletionProvider(engine).provideCompletionItems(
      createMockDocument(text) as unknown as vscode.TextDocument,
      new vscode.Position(0, text.length),
    );
    expect(list?.items.map((item) => item.filterText)).toEqual(['return']);
    expect((list?.items[0]?.insertText as vscode.SnippetString).value).toBe('return value$0');
  });
});

describe('Smart Signatures, Overrides, Dict Keys & Context Snippets', () => {
  const provider = new SmartSignatureCompletionProvider(engine);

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

describe('Auto f-String Upgrade', () => {
  it('upgrades plain string to f-string only when interpolated identifier exists in scope', async () => {
    const validSource = 'user_name = "Ada"\ngreeting = "Hello {user_name}!"\n';
    const offsetInsideString = validSource.indexOf('{user_name}') + 5;
    const edit = await planAutoFStringUpgrade(engine, validSource, offsetInsideString);
    expect(edit).toEqual({ row: 1, column: 11 });

    // Unknown symbol (e.g. JSON or placeholder template) should NOT trigger false-positive upgrade
    const unknownSource = 'payload = "{\\"unknown_key\\": 1}"\n';
    const noEdit = await planAutoFStringUpgrade(engine, unknownSource, 15);
    expect(noEdit).toBeNull();
  });

  it('is disabled by default and upgrades when explicitly enabled in settings', async () => {
    appliedWorkspaceEdits.length = 0;
    mockConfigValues.clear();
    const disposable = registerAutoFStringListener(engine);
    try {
      const text = 'user = "Ada"\nmsg = "Hello {user}"';
      const doc = createMockDocument(text);
      const closingQuoteCol = 'msg = "Hello {user}'.length;
      const changeEvent = {
        document: doc,
        reason: undefined,
        contentChanges: [
          {
            range: new vscode.Range(1, closingQuoteCol, 1, closingQuoteCol),
            text: '"',
          },
        ],
      };

      // Default (false): should NOT mutate document
      await (vscode.workspace as unknown as {
        emitDidChangeTextDocument: (e: unknown) => Promise<void>;
      }).emitDidChangeTextDocument(changeEvent);
      expect(appliedWorkspaceEdits).toHaveLength(0);

      // Opt-in (true): upgrades cleanly
      mockConfigValues.set('enableAutoFString', true);
      await (vscode.workspace as unknown as {
        emitDidChangeTextDocument: (e: unknown) => Promise<void>;
      }).emitDidChangeTextDocument(changeEvent);

      expect(appliedWorkspaceEdits).toHaveLength(1);
      expect(appliedWorkspaceEdits[0]?.edits[0]?.position).toEqual(new vscode.Position(1, 6));
      expect(appliedWorkspaceEdits[0]?.edits[0]?.text).toBe('f');

      appliedWorkspaceEdits.length = 0;
      const stale = (vscode.workspace as unknown as {
        emitDidChangeTextDocument: (e: unknown) => Promise<void>;
      }).emitDidChangeTextDocument(changeEvent);
      doc.version++;
      await stale;
      expect(appliedWorkspaceEdits).toHaveLength(0);
    } finally {
      mockConfigValues.clear();
      disposable.dispose();
    }
  });
});

describe('Code Actions (__init__ Field Generation & Quote Cycling)', () => {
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

  it('cycles Python quotes cleanly while handling escaping', () => {
    expect(cyclePythonQuotes("'say \"hi\"'")).toBe('"say \\"hi\\""');
    expect(cyclePythonQuotes('"say \\"hi\\""')).toBe('"""say "hi\\""""');
    expect(cyclePythonQuotes(String.raw`'slash\\"'`)).toBe(String.raw`"slash\\\""`);
    expect(cyclePythonQuotes(String.raw`"slash\\\""`)).toBe(String.raw`"""slash\\\""""`);
    expect(cyclePythonQuotes(`r'raw " quote'`)).toBeNull();
    expect(cyclePythonQuotes('f"hello"')).toBe('f"""hello"""');
    expect(cyclePythonQuotes('"""hello"""')).toBe("'hello'");
  });

  it('handles long continuations, triple-quoted strings and existing inline suites', () => {
    const longHeader = ['if check(', ...Array.from({ length: 25 }, () => '    item,'), '    last)'].join('\n');
    expect(planCompleteStatement(longHeader, 26)).toEqual({
      updatedCurrentLine: '    last):', nextLineIndent: '    ',
    });
    const triple = ['if check("""', '    if fake [ #   ', '    end"""'].join('\n');
    expect(planCompleteStatement(triple, 1)).toEqual({
      updatedCurrentLine: '    if fake [ #   ', nextLineIndent: '    ',
    });
    expect(planCompleteStatement(triple, 2).updatedCurrentLine).toBe('    end"""):');
    expect(planCompleteStatement('    if x: return  # done', 0)).toEqual({
      updatedCurrentLine: '    if x: return  # done', nextLineIndent: '    ',
    });
    expect(planCompleteStatement('    case   = value', 0).updatedCurrentLine).toBe('    case   = value');
    expect(planCompleteStatement('match value', 0).updatedCurrentLine).toBe('match value:');
  });
});

describe('Complete Current Statement & Smart String Split', () => {
  it('closes unclosed quotes, multiline brackets, adds colon on compound statements, and indents next line', () => {
    const source = 'def check(items):\n    if len(items.get("a")\n';
    const plan = planCompleteStatement(source, 1);
    expect(plan.updatedCurrentLine).toBe('    if len(items.get("a")):');
    expect(plan.nextLineIndent).toBe('        ');

    // Unclosed quote + paren on single line
    const unclosedQuotePlan = planCompleteStatement('    print("hello world', 0);
    expect(unclosedQuotePlan.updatedCurrentLine).toBe('    print("hello world")');
    expect(unclosedQuotePlan.nextLineIndent).toBe('    ');

    // Multiline function header: closes paren, adds colon, and indents relative to `def`
    const multilineDef = 'def process(\n    user_id: int,\n    strict: bool = True';
    const multilinePlan = planCompleteStatement(multilineDef, 2);
    expect(multilinePlan.updatedCurrentLine).toBe('    strict: bool = True):');
    expect(multilinePlan.nextLineIndent).toBe('    ');

    // Regular call statement: closes parens without adding colon
    const callSource = '    result = compute(a, [1, 2';
    const callPlan = planCompleteStatement(callSource, 0);
    expect(callPlan.updatedCurrentLine).toBe('    result = compute(a, [1, 2])');
    expect(callPlan.nextLineIndent).toBe('    ');
  });

  it('splits string literals on Enter, preserves repeated-split indent, and skips f-string {...}', async () => {
    const source = 'msg = f"Hello world"';
    const splitOffset = source.indexOf('world');
    const splitPlan = await planSplitStringAtOffset(engine, source, splitOffset);
    expect(splitPlan).not.toBeNull();
    expect(splitPlan?.replacement).toBe('(\n    f"Hello "\n    f"world"\n)');

    // Repeated split inside parenthesized string keeps aligned 4-space indent (not 8 spaces)
    const alreadySplit = 'msg = (\n    "Hello "\n    "beautiful world"\n)';
    const secondSplitOffset = alreadySplit.indexOf('world');
    const secondPlan = await planSplitStringAtOffset(engine, alreadySplit, secondSplitOffset);
    expect(secondPlan?.replacement).toBe('"beautiful "\n    "world"');

    // Does NOT split inside `{...}` interpolation expression
    const interpSource = 'msg = f"total = {compute(a, b)} items"';
    const insideInterp = interpSource.indexOf('a, b') + 2;
    const interpPlan = await planSplitStringAtOffset(engine, interpSource, insideInterp, '\n', {
      requireContentBeforeCursor: true,
    });
    expect(interpPlan).toBeNull();
  });

  it('infers clean snake_case and singularized names', () => {
    expect(inferVariableName('await client.fetch_user_profile(uid)')).toBe('user_profile');
    expect(inferLoopVariableName('company.addresses')).toBe('address');
    expect(inferLoopVariableName('db.databases')).toBe('database');
    expect(inferLoopVariableName('cfg.responses')).toBe('response');
    expect(inferLoopVariableName('job.statuses')).toBe('status');
    expect(inferLoopVariableName('game.quizzes')).toBe('quiz');
    expect(planCompleteStatement('    match = re.match(p, s', 0).updatedCurrentLine).toBe(
      '    match = re.match(p, s)',
    );
  });

  it('executes Complete Statement and Enter-inside-string commands cleanly with fallback outside strings', async () => {
    const disposables = registerSmartCommands(engine);
    defaultTypeCalls.length = 0;
    try {
      const replaced: Array<{ range: vscode.Range; text: string }> = [];
      const doc = createMockDocument('if check(x');
      const mockEditor = {
        document: doc,
        selection: new vscode.Selection(new vscode.Position(0, 10), new vscode.Position(0, 10)),
        selections: [new vscode.Selection(new vscode.Position(0, 10), new vscode.Position(0, 10))],
        edit: async (cb: (builder: { replace: (range: vscode.Range, text: string) => void }) => void) => {
          cb({
            replace: (range, text) => {
              replaced.push({ range, text });
            },
          });
          return true;
        },
      };
      (vscode.window as { activeTextEditor: unknown }).activeTextEditor = mockEditor;

      await vscode.commands.executeCommand('pycharmLite.completeStatement');
      expect(replaced).toHaveLength(1);
      expect(replaced[0]?.text).toBe('if check(x):\n    ');
      expect(mockEditor.selection.active).toEqual(new vscode.Position(1, 4));

      // Plain Enter outside string delegates to `default:type` `\n`
      await vscode.commands.executeCommand('pycharmLite.onEnterKey');
      expect(defaultTypeCalls).toEqual([{ text: '\n' }]);

      // Plain Enter inside single-line string splits across lines automatically
      replaced.length = 0;
      const strCode = 'text = "hello world"';
      const strCol = 'text = "hello '.length;
      const strPos = new vscode.Position(0, strCol);
      const strSel = new vscode.Selection(strPos, strPos);
      const strDoc = createMockDocument(strCode);
      mockEditor.document = strDoc;
      mockEditor.selection = strSel;
      mockEditor.selections = [strSel];

      await vscode.commands.executeCommand('pycharmLite.onEnterKey');
      expect(defaultTypeCalls).toHaveLength(1); // Did NOT fallback to raw newline
      expect(replaced).toHaveLength(1);
      expect(replaced[0]?.text).toBe('(\n    "hello "\n    "world"\n)');
      expect(mockEditor.selection.active).toEqual(new vscode.Position(2, 5));
    } finally {
      (vscode.window as { activeTextEditor: unknown }).activeTextEditor = undefined;
      for (const d of disposables) d.dispose();
    }
  });
});
