import * as vscode from 'vscode';

const COLORS = {
  'debugConsole.errorForeground': '#bbbbbb',
  'debugConsole.warningForeground': '#bbbbbb',
  'debugConsole.infoForeground': '#9cdcfe',
  'debugConsole.sourceForeground': '#888888',
  'debugConsoleInputIcon.foreground': '#3399ff',
} as const;
const SETTING = 'pycharmLite.enableDebugConsoleColors';
const STATE_KEY = 'debugConsoleColorBackup';
type ColorSettings = Record<string, unknown>;
type ColorBackup = Readonly<Record<string, { readonly previous?: string | null }>>;

export function applyDebugConsoleColors(current: ColorSettings): {
  readonly next: ColorSettings;
  readonly backup: ColorBackup;
} {
  const next = { ...current };
  const backup: Record<string, { previous?: string | null }> = {};
  for (const [key, color] of Object.entries(COLORS)) {
    if (current[key] === color) continue;
    const prior = current[key];
    if (Object.hasOwn(current, key) && typeof prior !== 'string' && prior !== null) continue;
    backup[key] = typeof prior === 'string' || prior === null ? { previous: prior } : {};
    next[key] = color;
  }
  return { next, backup };
}

export function restoreDebugConsoleColors(current: ColorSettings, backup: ColorBackup): ColorSettings {
  const next = { ...current };
  for (const [key, color] of Object.entries(COLORS)) {
    if (!Object.hasOwn(backup, key) || current[key] !== color) continue;
    const prior = backup[key]?.previous;
    if (prior === undefined) delete next[key];
    else next[key] = prior;
  }
  return next;
}

export function registerDebugConsoleColors(state: vscode.Memento): vscode.Disposable {
  let queue = Promise.resolve();
  let disposed = false;

  async function refresh(): Promise<void> {
    if (disposed) return;
    const enabled = vscode.workspace.getConfiguration('pycharmLite').get('enableDebugConsoleColors', false);
    const backup = state.get<ColorBackup>(STATE_KEY);
    if (enabled === (backup !== undefined)) return;
    const workbench = vscode.workspace.getConfiguration('workbench');
    const current = workbench.inspect<ColorSettings>('colorCustomizations')?.globalValue ?? {};
    if (enabled) {
      const patch = applyDebugConsoleColors(current);
      const managedKeys = Object.keys(patch.backup);
      if (!managedKeys.length) return;
      await state.update(STATE_KEY, patch.backup);
      const latest = workbench.inspect<ColorSettings>('colorCustomizations')?.globalValue ?? {};
      const next = { ...latest };
      for (const key of managedKeys) {
        if (latest[key] === current[key]) next[key] = patch.next[key];
      }
      if (managedKeys.some((key) => latest[key] !== next[key])) {
        await workbench.update('colorCustomizations', next, vscode.ConfigurationTarget.Global);
      }
    } else if (backup) {
      const restored = restoreDebugConsoleColors(current, backup);
      if (Object.keys(backup).some((key) => restored[key] !== current[key])) {
        await workbench.update(
          'colorCustomizations',
          Object.keys(restored).length ? restored : undefined,
          vscode.ConfigurationTarget.Global,
        );
      }
      await state.update(STATE_KEY, undefined);
    }
  }

  function schedule(): void {
    queue = queue.then(refresh).catch((error: unknown) => {
      console.error('[pycharm-lite] Debug Console styling failed:', error);
    });
  }

  const listener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(SETTING)) schedule();
  });
  schedule();
  return {
    dispose: () => {
      disposed = true;
      listener.dispose();
    },
  };
}
