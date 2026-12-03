import { expect, it } from 'vitest';
import {
  planGroupApply,
  planGroupRestore,
  SETTINGS_GROUPS,
  settingsGroupKey,
} from '../../src/core/settings-groups.js';

it('exposes one unique toggle per group matching package.json', async () => {
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile('package.json', 'utf8')) as {
    contributes: { configuration: { properties: Record<string, { default: boolean }> } };
  };
  const ids = SETTINGS_GROUPS.map((group) => group.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const group of SETTINGS_GROUPS) {
    expect(pkg.contributes.configuration.properties[settingsGroupKey(group)]?.default).toBe(false);
  }
});

it('plans apply and restore without touching unmanaged or user-edited keys', () => {
  const entries = { a: 1, b: { x: true }, c: 'same', d: 4 };
  const current = { a: 0, b: { x: true, y: 1 }, c: 'same' };
  const { backup, writes } = planGroupApply(entries, current);
  expect(writes).toEqual({ a: 1, b: { x: true }, d: 4 });
  expect(backup).toEqual({ a: { previous: 0 }, b: { previous: { x: true, y: 1 } }, d: {} });

  const applied = { ...current, ...writes, d: 5 };
  expect(planGroupRestore(entries, applied, backup)).toEqual({ a: 0, b: { x: true, y: 1 } });
  expect(Object.hasOwn(planGroupRestore(entries, { ...applied, d: 4 }, backup), 'd')).toBe(true);
});
