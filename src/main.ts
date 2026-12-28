import './style.css';
import './preview.ts';
import { initEditor, getCode, setCode, getCurrentFilePath, setCurrentFilePath, isModified, markSaved, newDocument } from './editor.ts';
import { initConsole, consoleClear, consoleLog, consoleError, consoleWarn } from './console.ts';
import { initParameters, getSettings, getResolved, onOriginChange, onPrinterChange } from './parameters.ts';
import { showComputing, updateBed, updateOrigin, applyPreviewData } from './preview.ts';
import { sidecar, SidecarError, Report } from './sidecar.ts';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { message } from '@tauri-apps/plugin-dialog';

// ---- Init ----

initConsole('console-output');
initEditor('monaco-container');

// ---- Title helpers ----

// Name shown for a document that has no file yet (e.g. a bundled example).
let untitledName = 'Untitled';

function updateTitle(): void {
  const path = getCurrentFilePath();
  const name = path ? path.split('/').pop() ?? untitledName : untitledName;
  document.title = (isModified() ? '• ' : '') + name + ' — G-coordinator';
}

window.addEventListener('editor-dirty', updateTitle);

// ---- Save helpers ----

async function saveFile(): Promise<boolean> {
  const path = getCurrentFilePath();
  if (!path) return saveFileAs();
  try {
    await invoke('save_script', { path, code: getCode() });
    markSaved();
    updateTitle();
    return true;
  } catch (e) {
    consoleError('Failed to save: ' + String(e));
    return false;
  }
}

async function saveFileAs(): Promise<boolean> {
  try {
    const newPath: string | null = await invoke('save_script_dialog', { code: getCode() });
    if (newPath) {
      setCurrentFilePath(newPath);
      markSaved();
      updateTitle();
      consoleLog(`Saved: ${newPath}`);
      return true;
    }
    return false;
  } catch (e) {
    consoleError('Failed to save: ' + String(e));
    return false;
  }
}

/** Ask what to do with unsaved changes. Returns true if it is OK to proceed. */
async function confirmDiscardChanges(): Promise<boolean> {
  if (!isModified()) return true;
  const SAVE = 'Save';
  const DONT_SAVE = "Don't Save";
  const answer = await message('Do you want to save the changes you made?', {
    title: 'G-coordinator',
    kind: 'warning',
    buttons: { yes: SAVE, no: DONT_SAVE, cancel: 'Cancel' },
  });
  if (answer === SAVE || answer === 'Yes') return saveFile();
  return answer === DONT_SAVE || answer === 'No';
}

async function newFile(): Promise<void> {
  if (!(await confirmDiscardChanges())) return;
  newDocument();
  untitledName = 'Untitled';
  updateTitle();
  consoleClear();
}

async function openFile(): Promise<void> {
  if (!(await confirmDiscardChanges())) return;
  try {
    const result: { path: string; content: string; bundled: boolean } | null = await invoke('open_file');
    if (result) {
      setCode(result.content);
      // Bundled examples live inside the app and are opened as untitled copies.
      setCurrentFilePath(result.bundled ? null : result.path);
      untitledName = result.bundled ? (result.path.split('/').pop() ?? 'Untitled') : 'Untitled';
      markSaved();
      updateTitle();
      consoleClear();
      consoleLog(result.bundled
        ? `Opened example: ${result.path.split('/').pop()} (Save will ask for a location)`
        : `Opened: ${result.path}`);
    }
  } catch (e: unknown) {
    consoleError('Failed to open file: ' + String(e));
  }
}

// ---- Unsaved changes on close (window close button, Cmd+W) ----

const appWindow = getCurrentWindow();

appWindow.onCloseRequested(async (event) => {
  if (!(await confirmDiscardChanges())) event.preventDefault();
}).catch(console.error);

// ---- Native menu (shortcuts are defined in src-tauri/src/lib.rs) ----

let menuBusy = false;

listen<string>('menu', async (event) => {
  // Ignore repeated shortcuts while a dialog from a previous one is open.
  if (menuBusy) return;
  menuBusy = true;
  try {
    switch (event.payload) {
      case 'new':              await newFile(); break;
      case 'open':             await openFile(); break;
      case 'save':             await saveFile(); break;
      case 'save_as':          await saveFileAs(); break;
      case 'run':              document.getElementById('run-btn')?.click(); break;
      case 'export_gcode':     clickIfEnabled('export-gcode-btn'); break;
      case 'quit':             if (await confirmDiscardChanges()) await appWindow.destroy(); break;
    }
  } finally {
    menuBusy = false;
  }
}).catch(console.error);

function clickIfEnabled(id: string): void {
  const el = document.getElementById(id);
  if (el && !el.hasAttribute('disabled')) el.click();
}

updateTitle();

let lastPickleB64: string | null = null;

onPrinterChange((r) => {
  updateBed(r.printable_area);
  updateOrigin(r.origin[0], r.origin[1]);
  if (r.stdout) consoleWarn(r.stdout.trim());
});
onOriginChange(updateOrigin);
initParameters('settings-panel').catch((e) => consoleError('Failed to load settings: ' + String(e)));

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function scriptDir(): string | null {
  const path = getCurrentFilePath();
  if (!path) return null;
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i > 0 ? path.slice(0, i) : null;
}

// ---- Run button ----

if (!navigator.userAgent.includes('Mac')) {
  document.getElementById('run-btn')!.title = 'Run (Ctrl+R / Ctrl+Enter)';
}

const runBtn = document.getElementById('run-btn')!;
const exportBtn = document.getElementById('export-gcode-btn')!;

runBtn.addEventListener('click', async () => {
  // Save edits to an existing file first. Documents without a file
  // (new or bundled examples) run as they are; saving is left to the user.
  if (getCurrentFilePath() && isModified()) {
    const saved = await saveFile();
    if (!saved) return;
  }

  consoleClear();
  showComputing(true);
  runBtn.setAttribute('disabled', '');
  exportBtn.setAttribute('disabled', '');
  lastPickleB64 = null;

  try {
    const result = await sidecar.run(getCode(), getSettings(), scriptDir());
    if (result.stdout) consoleLog(result.stdout.replace(/\n$/, ''));
    lastPickleB64 = result.pickle_b64;
    exportBtn.removeAttribute('disabled');
    applyPreviewData({
      path_lengths: result.path_lengths,
      coords_b64: result.coords_b64,
      travel_path_lengths: result.travel_path_lengths,
      travel_coords_b64: result.travel_coords_b64,
      nozzleSize: result.nozzleSize,
      speed_b64: result.speed_b64,
      extrusion_b64: result.extrusion_b64,
    });
  } catch (e: unknown) {
    if (e instanceof SidecarError && e.stdout) consoleLog(e.stdout.replace(/\n$/, ''));
    consoleError(errorText(e));
    showComputing(false);
  } finally {
    runBtn.removeAttribute('disabled');
  }
});

// ---- Open file button ----

document.getElementById('open-btn')!.addEventListener('click', () => { openFile(); });

// ---- Export G-code button ----

function defaultGcodeName(): string {
  const path = getCurrentFilePath();
  const base = (path ? path.split(/[\\/]/).pop()! : untitledName).replace(/\.py$/i, '');
  const bambu = getResolved()?.machine.name.startsWith('Bambu Lab') ?? false;
  return (base || 'output') + (bambu ? '.gcode.3mf' : '.gcode');
}

function logReport(r: Report): void {
  const [x, y, z] = r.size.map((v) => Math.round(v * 10) / 10);
  consoleLog(`${r.machine} / ${r.filament}`);
  consoleLog(`Size ${x} × ${y} × ${z} mm, ${r.layers} layers, ${r.time}, ` +
    `${(r.filament_mm / 1000).toFixed(2)} m / ${r.filament_g.toFixed(1)} g of filament`);
  for (const w of r.warnings) consoleWarn('Warning: ' + w.message);
  for (const err of r.errors) consoleError('Error: ' + err.message);
}

exportBtn.addEventListener('click', async () => {
  if (!lastPickleB64) {
    consoleError('Run the script first to generate print paths.');
    return;
  }
  let path: string | null = await invoke('gcode_save_path', { defaultName: defaultGcodeName() });
  if (!path) return;
  // A Bambu Lab print file must end in .gcode.3mf
  if (/\.3mf$/i.test(path) && !/\.gcode\.3mf$/i.test(path)) path = path.replace(/\.3mf$/i, '.gcode.3mf');

  consoleLog('Generating G-code...');
  exportBtn.setAttribute('disabled', '');
  try {
    const result = await sidecar.export(lastPickleB64, getSettings(), path);
    if (result.stdout) consoleWarn(result.stdout.trim());
    logReport(result.report);
    consoleLog('G-code saved: ' + result.path);
  } catch (e: unknown) {
    if (e instanceof SidecarError) {
      if (e.stdout) consoleWarn(e.stdout.trim());
      if (e.report) { logReport(e.report); consoleError('The G-code was not written.'); }
      else consoleError('G-code generation failed: ' + e.message);
    } else {
      consoleError('Export failed: ' + errorText(e));
    }
  } finally {
    exportBtn.removeAttribute('disabled');
  }
});

// ---- Resizable panes ----

setupResizer('v-resize-left', 'left-pane', 'width', true);
setupResizer('v-resize-right', 'right-pane', 'width', false);
setupResizer('h-resize-handle', 'console-wrapper', 'height', false);

function setupResizer(handleId: string, targetId: string, dimension: 'width' | 'height', leftOrTop: boolean): void {
  const handle = document.getElementById(handleId)!;
  const target = document.getElementById(targetId)!;

  let startPos = 0;
  let startSize = 0;

  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    handle.classList.add('dragging');
    startPos = dimension === 'width' ? e.clientX : e.clientY;
    startSize = dimension === 'width' ? target.offsetWidth : target.offsetHeight;

    const onMove = (e: MouseEvent) => {
      const current = dimension === 'width' ? e.clientX : e.clientY;
      const delta = leftOrTop ? current - startPos : startPos - current;
      const newSize = Math.max(80, startSize + delta);
      target.style[dimension] = newSize + 'px';
    };

    const onUp = () => {
      handle.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.dispatchEvent(new Event('resize'));
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}
