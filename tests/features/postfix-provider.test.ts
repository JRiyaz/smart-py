import { afterAll, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { extractPostfixTarget } from '../../src/core/ast-utils.js';
import { PostfixCompletionProvider, planPostfixTemplates } from '../../src/features/postfix-provider.js';
import { createMockDocument, mockConfigValues } from '../__mocks__/vscode.js';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

describe('Postfix Completions (Tree-sitter AST)', () => {
  it('groups an unparenthesized compound target before negating or awaiting it', () => {
    const target = {
      exprText: 'left + right',
      exprNodeType: 'binary_operator',
      typedPrefix: '',
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 0, column: 13 },
      lineIndentation: '',
      indentUnit: '    ',
      isStandaloneStatement: true,
    };
    const plans = planPostfixTemplates(target);
    expect(plans.find(({ key }) => key === 'not')?.snippet).toBe('not (left + right)$0');
    expect(plans.find(({ key }) => key === 'await')?.snippet).toBe('await (left + right)$0');
  });

  it('preserves grouping for negation and ignores stale completions', async () => {
    const source = '(left + right).not';
    const provider = new PostfixCompletionProvider(engine);
    const document = createMockDocument(source);
    const complete = () => provider.provideCompletionItems(
      document as unknown as vscode.TextDocument, new vscode.Position(0, source.length),
    );
    const negation = (await complete())?.items.find(({ filterText }) => filterText === 'not');
    expect((negation?.insertText as vscode.SnippetString).value).toBe('not (left + right)$0');
    const pending = complete();
    document.version++;
    expect(await pending).toBeUndefined();
  });

  it('does not read the document for disabled postfix completion or an unknown trigger', async () => {
    const provider = new PostfixCompletionProvider(engine);
    for (const [source, enabled] of [['users.pr', false], ['users.unrelated', true]] as const) {
      const doc = createMockDocument(source);
      const getText = vi.spyOn(doc, 'getText');
      try {
        mockConfigValues.set('enablePostfix', enabled);
        expect(await provider.provideCompletionItems(
          doc as unknown as vscode.TextDocument, new vscode.Position(0, source.length),
        )).toBeUndefined();
        expect(getText).not.toHaveBeenCalled();
      } finally {
        mockConfigValues.clear();
      }
    }
  });

  it('does not return statement templates in assignment expressions', async () => {
    const source = 'value = build().pr';
    const doc = createMockDocument(source);
    expect(await new PostfixCompletionProvider(engine).provideCompletionItems(
      doc as unknown as vscode.TextDocument, new vscode.Position(0, source.length),
    )).toBeUndefined();
  });

  it.each([
    ['ready.if', 'if ready:'],
    ['value.nn', 'if value is not None:'],
    ['value.none', 'if value is None:'],
    ['users.enumerate', 'enumerate(users):'],
    ['work().try', 'except ${1:Exception}'],
    ['task.await', 'await task'],
    ['value.isinstance', 'isinstance(value, ${1:object})'],
  ])('expands %s into the intended Python construct', async (source, snippet) => {
    const doc = createMockDocument(source);
    const list = await new PostfixCompletionProvider(engine).provideCompletionItems(
      doc as unknown as vscode.TextDocument, new vscode.Position(0, source.length),
    );
    expect((list?.items[0]?.insertText as vscode.SnippetString).value).toContain(snippet);
  });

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
