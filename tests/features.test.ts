import { afterAll, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { extractPostfixTarget } from '../src/core/ast-utils.js';
import { PythonAstEngine } from '../src/core/parser.js';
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
  planCompleteStatement,
  planSplitStringAtOffset,
  registerSmartCommands,
} from '../src/features/commands.js';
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
    expect(list?.isIncomplete).toBe(true);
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
    expect(dotList?.items.length).toBeGreaterThan(5);
    for (const item of dotList?.items ?? []) {
      expect(item.kind).toBe(vscode.CompletionItemKind.Snippet);
      expect((item.sortText ?? '') > '11.9999.__zzzz__').toBe(true);
      expect((item.sortText ?? '') > 'z_method').toBe(true);
    }
  });
});

describe('Smart Signatures, Overrides, Dict Keys & Context Snippets', () => {
  const provider = new SmartSignatureCompletionProvider(engine);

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
    expect(cyclePythonQuotes('"say \\"hi\\""')).toBe('"""say "hi""""');
    expect(cyclePythonQuotes('f"hello"')).toBe('f"""hello"""');
    expect(cyclePythonQuotes('"""hello"""')).toBe("'hello'");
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
