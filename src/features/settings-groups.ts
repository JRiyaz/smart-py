import * as vscode from 'vscode';
import {
  planGroupApply,
  planGroupRestore,
  SETTINGS_GROUPS,
  settingsGroupKey,
  type SettingsBackup,
  type SettingsGroup,
} from '../core/settings-groups.js';

const stateKey = (group: SettingsGroup): string => `settingsGroupBackup.${group.id}`;

export function registerSettingsGroups(state: vscode.Memento): vscode.Disposable {
  let queue = Promise.resolve();
  let disposed = false;

  function readGlobal(keys: readonly string[]): Record<string, unknown> {
    const root = vscode.workspace.getConfiguration('');
    const current: Record<string, unknown> = {};
    for (const key of keys) {
      const value = root.inspect<unknown>(key)?.globalValue;
      if (value !== undefined) current[key] = value;
    }
    return current;
  }

  async function writeAll(writes: Readonly<Record<string, unknown>>): Promise<void> {
    const root = vscode.workspace.getConfiguration('');
    for (const [key, value] of Object.entries(writes)) {
      await root.update(key, value, vscode.ConfigurationTarget.Global);
    }
  }

  async function refresh(group: SettingsGroup): Promise<void> {
    if (disposed) return;
    const enabled = vscode.workspace.getConfiguration('pycharmLite').get(`settings.${group.id}`, false);
    const backup = state.get<SettingsBackup>(stateKey(group));
    if (enabled === (backup !== undefined)) return;
    const current = readGlobal(Object.keys(group.entries));
    if (enabled) {
      const plan = planGroupApply(group.entries, current);
      await state.update(stateKey(group), plan.backup);
      await writeAll(plan.writes);
    } else if (backup) {
      await writeAll(planGroupRestore(group.entries, current, backup));
      await state.update(stateKey(group), undefined);
    }
  }

  function schedule(group: SettingsGroup): void {
    queue = queue.then(() => refresh(group)).catch((error: unknown) => {
      console.error(`[pycharm-lite] Settings group "${group.id}" failed:`, error);
    });
  }

  const listener = vscode.workspace.onDidChangeConfiguration((event) => {
    for (const group of SETTINGS_GROUPS) {
      if (event.affectsConfiguration(settingsGroupKey(group))) schedule(group);
    }
  });
  for (const group of SETTINGS_GROUPS) schedule(group);
  return {
    dispose: () => {
      disposed = true;
      listener.dispose();
    },
  };
}
