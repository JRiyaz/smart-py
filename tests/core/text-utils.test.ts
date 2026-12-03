import { expect, it } from 'vitest';
import {
  cyclePythonQuotes, detectIndentUnit, getLineIndentation, inferLoopVariableName, inferVariableName, minimalTextEdit, singularize,
  toSnakeCase,
} from '../../src/core/text-utils.js';

it('computes the smallest replacement between two texts', () => {
  expect(minimalTextEdit('same', 'same')).toBeNull();
  expect(minimalTextEdit('x=1\ny=2\n', 'x = 1\ny=2\n')).toEqual({ start: 1, end: 2, text: ' = ' });
  expect(minimalTextEdit('abc', 'abcd')).toEqual({ start: 3, end: 3, text: 'd' });
  expect(minimalTextEdit('abcd', 'ad')).toEqual({ start: 1, end: 3, text: '' });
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

it.each([
  ['cfg["RefreshRate"]', 'refresh_rate'], ['records[0]', 'record'], ['request.current_user', 'current_user'],
  ['value', 'value_copy'], ['[1, 2]', 'items'], ['{"x": 1}', 'mapping'], ['(1, 2)', 'result'],
  ['r"notes"', 'text'], ['42', 'value'], ['get_for()', 'result'],
])('infers a usable variable name for %s', (expression, name) => {
  expect(inferVariableName(expression)).toBe(name);
});

it('uses safe names for reserved words, leading digits, and unknown iterables', () => {
  expect(toSnakeCase('HTTPServer')).toBe('http_server');
  expect(toSnakeCase('123Report')).toBe('_123_report');
  expect(toSnakeCase('class')).toBe('class_value');
  expect(toSnakeCase('___')).toBe('value');
  expect(toSnakeCase('---')).toBe('value');
  expect(inferVariableName('  ')).toBe('value');
  expect(inferVariableName('whiles[0]')).toBe('item');
  expect(singularize('STATUS')).toBe('status');
  expect(inferLoopVariableName('whiles')).toBe('item');
  expect(getLineIndentation('plain')).toBe('');
  expect(inferLoopVariableName('get_people()')).toBe('person');
  expect(inferLoopVariableName('[1, 2]')).toBe('item');
  expect(inferLoopVariableName('item')).toBe('item_item');
});

it('preserves actual indentation style and falls back when there is no indented code', () => {
  expect(detectIndentUnit('    # comment\n\nclass Service:\n\tpass')).toBe('\t');
  expect(detectIndentUnit('if ready:\n  work()')).toBe('  ');
  expect(detectIndentUnit('# comment\npass', '  ')).toBe('  ');
});

it('keeps multiline literals triple-quoted and declines unsupported quote conversions', () => {
  expect(cyclePythonQuotes('"""line 1\nline 2"""')).toBe("'''line 1\nline 2'''");
  expect(cyclePythonQuotes("'''line 1\nline 2'''")).toBe('"""line 1\nline 2"""');
  expect(cyclePythonQuotes('not a literal')).toBeNull();
  expect(cyclePythonQuotes('f"""\'{value}"""')).toBeNull();
});

it('infers clean snake_case and singularized names', () => {
  expect(inferVariableName('await client.fetch_user_profile(uid)')).toBe('user_profile');
  expect(inferLoopVariableName('company.addresses')).toBe('address');
  expect(inferLoopVariableName('db.databases')).toBe('database');
  expect(inferLoopVariableName('cfg.responses')).toBe('response');
  expect(inferLoopVariableName('job.statuses')).toBe('status');
  expect(inferLoopVariableName('game.quizzes')).toBe('quiz');
});
