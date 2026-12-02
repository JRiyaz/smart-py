import { expect, it } from 'vitest';
import { planCompleteStatement } from '../../src/core/statement-utils.js';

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

it('closes the call in a match assignment without appending a colon', () => {
  expect(planCompleteStatement('    match = re.match(p, s', 0).updatedCurrentLine).toBe(
    '    match = re.match(p, s)',
  );
});

it.each([
  ['if ready: # note', 0, 'if ready: # note', '    '],
  ['if lambda x: x', 0, 'if lambda x: x:', '    '],
  ['if ready:# note', 0, 'if ready:  # note', '    '],
  ['if xlambda or lambda_value != 1', 0, 'if xlambda or lambda_value != 1:', '    '],
  ['lambda x: x', 0, 'lambda x: x', ''],
  ['value = lambda', 0, 'value = lambda', ''],
  ['match x == y', 0, 'match x == y:', '    '],
  ['broken = call(\n@decorator', 1, '@decorator', ''],
  ['', 1, '', ''],
  ['    # commentary', 0, '    # commentary', '    '],
  ['old = call(\nif ready', 1, 'if ready:', '    '],
  ['broken = "text\nnext_value', 1, 'next_value', ''],
  [String.raw`print("escaped \" quote`, 0, String.raw`print("escaped \" quote")`, ''],
])('handles Python statement context: %j', (source, row, updatedCurrentLine, nextLineIndent) => {
  expect(planCompleteStatement(source, row)).toEqual({ updatedCurrentLine, nextLineIndent });
});
