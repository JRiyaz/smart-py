import { expect, it } from 'vitest';
import { planIntroduceVariable } from '../../src/core/introduce-variable.js';
import { withAst } from '../helpers/ast.js';

async function plan(marked: string, eol = '\n') {
  const start = marked.indexOf('[|');
  const end = marked.indexOf('|]') - 2;
  const source = marked.replace('[|', '').replace('|]', '');
  const edit = await withAst(source, (root) => planIntroduceVariable(root, source, start, end, eol));
  return { source, edit };
}

it('extracts one expression into a linked name and leaves the rest of the statement untouched', async () => {
  const { source, edit } = await plan([
    'def total():',
    '    # Keep with the return statement',
    '    return [|compute_total()|] + fee()  # total with fee',
  ].join('\n'));
  expect(edit?.text).toBe('    ${1:total_2} = compute_total()\n    # Keep with the return statement\n    return $1$0');
  expect(source.slice(0, edit?.start)).toBe('def total():\n');
  expect(source.slice(edit?.end)).toBe(' + fee()  # total with fee');
});

it('preserves line endings, tabs, and literal snippet metacharacters', async () => {
  const { source, edit } = await plan([
    'def f():',
    '\tvalue = (',
    '\t    [|"$1\\\\path}"|] + value_suffix',
    '\t)',
  ].join('\r\n'), '\r\n');
  expect(edit?.text).toBe('\t${1:text} = "\\$1\\\\\\\\path\\}"\r\n\tvalue = (\r\n\t    $1$0');
  expect(source.slice(edit?.end)).toBe(' + value_suffix\r\n\t)');
});

it('avoids collisions from later references and leaves the script header in place', async () => {
  const { source, edit } = await plan([
    '#!/usr/bin/env python',
    '# coding: utf-8',
    '# Configuration source',
    'settings =  [| read_config() |] ',
    'report(config, config_2)',
  ].join('\n'));
  expect(source.slice(0, edit?.start)).toBe('#!/usr/bin/env python\n# coding: utf-8\n');
  expect(edit?.text).toBe('${1:config_3} = read_config()\n# Configuration source\nsettings =   $1$0');
});

it.each([
  ['payload = [|make_packet()|]', 'packet'],
  ['if [|is_ready()|] and expensive_check():\n    pass', 'is_ready_2'],
  ['def f():\n    return not [|check()|]', 'check_2'],
  ['x = [|factory()|](arg)', 'factory_2'],
  ['value = [|fetch_records()|][index()]', 'records'],
  ['[|load_service()|].start()', 'service'],
  ['def f():\n    return [|first()|] < later()', 'first_2'],
  ['async def f():\n    return await [|fetch_data()|]', 'data'],
])('accepts a selection evaluated first: %s', async (marked, name) => {
  const { edit } = await plan(marked);
  expect(edit?.text).toContain(`\${1:${name}} = `);
});

it.each([
  'result = normalize([|load_config()|])',
  'result = left() + [|right()|]',
  'result = flag and [|maybe()|]',
  'result = left() < [|later()|]',
  'result = 1 if [|ready()|] else 0',
  'result = [[|transform(i)|] for i in values]',
  'while [|ready()|]:\n    pass',
  'if ready:\n    pass\nelif [|other()|]:\n    pass',
  'class C:\n    if ready:\n        item = [|build()|]',
  'if ready: item = [|build()|]',
  'value: int = [|count()|]',
  'value += [|count()|]',
  'def f():\n    """[|Docs|]"""\n    pass',
  'def f():\n    [|"""Docs"""|]\n    pass',
  'value = fe[|tch|]()',
  'value = [|fetch(\n    item,\n)|]',
  '[|  |]',
])('does not offer an unsafe or incomplete selection: %s', async (marked) => {
  expect((await plan(marked)).edit).toBeNull();
});
