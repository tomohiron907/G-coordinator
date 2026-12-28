// Print settings panel (gcoordinator 1.x).
//
// The printer, filament and bed type are chosen by name; every other value shows
// what the presets give and can be changed. Only the changed values are saved
// (settings.json is the flat gcoordinator settings format), so they keep
// following the presets until the user sets them.

import { invoke } from '@tauri-apps/api/core';
import { sidecar, Settings, Resolved, MachineEntry } from './sidecar.ts';

type Kind = 'number' | 'bool' | 'origin';

interface Field {
  key: string;
  label: string;
  kind: Kind;
  unit?: string;
  step?: number;
  min?: number;
  max?: number;
}

const GROUPS: { title: string; fields: Field[] }[] = [
  { title: 'Layer', fields: [
    { key: 'layer_height', label: 'Height', kind: 'number', unit: 'mm', step: 0.01, min: 0.01 },
  ] },
  { title: 'Speed', fields: [
    { key: 'print_speed',  label: 'Print',  kind: 'number', unit: 'mm/s', step: 1, min: 1 },
    { key: 'travel_speed', label: 'Travel', kind: 'number', unit: 'mm/s', step: 1, min: 1 },
  ] },
  { title: 'Temperature', fields: [
    { key: 'nozzle_temperature', label: 'Nozzle', kind: 'number', unit: '°C', step: 1, min: 0 },
    { key: 'bed_temperature',    label: 'Bed',    kind: 'number', unit: '°C', step: 1, min: 0 },
  ] },
  { title: 'Cooling', fields: [
    { key: 'fan_speed', label: 'Fan', kind: 'number', unit: '%', step: 1, min: 0, max: 100 },
  ] },
  { title: 'Extrusion', fields: [
    { key: 'extrusion_multiplier', label: 'Multiplier', kind: 'number', step: 0.01, min: 0.01 },
    { key: 'filament_diameter',    label: 'Filament ⌀', kind: 'number', unit: 'mm', step: 0.05, min: 0.1 },
  ] },
  { title: 'Travel', fields: [
    { key: 'retraction',                label: 'Retraction',     kind: 'bool' },
    { key: 'retraction_distance',       label: 'Retract',        kind: 'number', unit: 'mm', step: 0.1, min: 0 },
    { key: 'unretraction_distance',     label: 'Unretract',      kind: 'number', unit: 'mm', step: 0.1, min: 0 },
    { key: 'z_hop',                     label: 'Z hop',          kind: 'bool' },
    { key: 'z_hop_distance',            label: 'Z hop height',   kind: 'number', unit: 'mm', step: 0.1, min: 0 },
    { key: 'retraction_minimum_travel', label: 'Min. travel',    kind: 'number', unit: 'mm', step: 0.5, min: 0 },
  ] },
  { title: 'Origin (bed position of 0, 0)', fields: [
    { key: 'origin', label: 'X, Y', kind: 'origin', unit: 'mm', step: 1 },
  ] },
];

let settings: Settings = {};
let resolved: Resolved | null = null;
let machines: MachineEntry[] = [];
let root: HTMLElement;
let printerCb: ((r: Resolved) => void) | null = null;
let originCb: ((x: number, y: number) => void) | null = null;
let resolveSeq = 0;

export function getSettings(): Settings {
  return { ...settings };
}

export function getResolved(): Resolved | null {
  return resolved;
}

/** Called after the printer, filament or bed type changed (and on start). */
export function onPrinterChange(cb: (r: Resolved) => void): void {
  printerCb = cb;
}

export function onOriginChange(cb: (x: number, y: number) => void): void {
  originCb = cb;
}

export async function initParameters(containerId: string): Promise<void> {
  root = document.getElementById(containerId) as HTMLElement;
  settings = await invoke<Settings>('get_settings');
  render();
  sidecar.machines().then((list) => { machines = list; render(); }).catch(() => {});
  await refresh();
}

/** Re-read the printer presets (after the printer, filament or bed type changed). */
export async function refresh(): Promise<void> {
  const seq = ++resolveSeq;
  setStatus('Loading printer profile…');
  try {
    const r = await sidecar.resolve(settings);
    if (seq !== resolveSeq) return;
    resolved = r;
    setStatus(null);
    render();
    printerCb?.(r);
  } catch (e) {
    if (seq !== resolveSeq) return;
    resolved = null;
    render();
    setStatus(e instanceof Error ? e.message : String(e), true);
  }
}

function save(): void {
  invoke('save_settings', { settings }).catch((e) => console.error('Failed to save settings:', e));
}

/** Change one value. Rows update in place, so the input being edited keeps its focus. */
function setValue(key: string, value: unknown, rerender = false): void {
  if (value === undefined) delete settings[key];
  else settings[key] = value;
  save();
  if (key === 'origin') {
    const [x, y] = currentOrigin();
    originCb?.(x, y);
  }
  if (rerender) { render(); return; }
  const row = root.querySelector(`.sp-row[data-key="${key}"]`) as HTMLElement | null;
  if (!row) return;
  const overridden = key in settings;
  row.classList.toggle('overridden', overridden);
  (row.querySelector('.sp-reset') as HTMLElement).style.visibility = overridden ? 'visible' : 'hidden';
  row.title = `${key}: ${overridden ? 'set here' : (resolved?.base_sources[key] ?? '')}`;
}

function setPrinter(key: 'machine' | 'filament' | 'bed_type', value: string | undefined): void {
  if (value === undefined || value === '') delete settings[key];
  else settings[key] = value;
  // A filament and a plate belong to a printer: choose again after changing the printer.
  if (key === 'machine') { delete settings.filament; delete settings.bed_type; }
  save();
  render();
  refresh();
}

function currentOrigin(): [number, number] {
  const o = settings.origin as [number, number] | undefined;
  if (Array.isArray(o)) return o;
  return resolved ? resolved.origin : [0, 0];
}

// ---- Rendering ----

let statusText: string | null = null;
let statusIsError = false;

function setStatus(text: string | null, error = false): void {
  statusText = text;
  statusIsError = error;
  const el = root?.querySelector('.sp-status') as HTMLElement | null;
  if (el) {
    el.textContent = text ?? '';
    el.hidden = !text;
    el.classList.toggle('error', error);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function fmt(v: unknown): string {
  if (typeof v === 'number') return String(Math.round(v * 1e6) / 1e6);
  return String(v ?? '');
}

function render(): void {
  if (!root) return;
  const scrollTop = root.scrollTop;
  root.textContent = '';

  // ---- Printer ----
  const printer = el('div', 'sp-group');
  printer.append(el('div', 'sp-group-title', 'Printer'));

  printer.append(...machineSelects());

  const filament = el('select', 'sp-input') as HTMLSelectElement;
  const current = resolved?.filament_short ?? '';
  const names = resolved?.filaments ?? [];
  addOption(filament, '', current ? `${current} (default)` : '(printer default)');
  for (const f of names) addOption(filament, f, f);
  filament.value = (settings.filament as string) ?? '';
  filament.disabled = !resolved || names.length === 0;
  filament.addEventListener('change', () => setPrinter('filament', filament.value || undefined));
  printer.append(labeled('Filament', filament, true));

  const bed = el('select', 'sp-input') as HTMLSelectElement;
  const defaultBed = resolved ? String(resolved.rows.find(r => r.key === 'bed_type')?.value ?? '') : '';
  addOption(bed, '', settings.bed_type ? 'Printer default' : `${defaultBed || 'Printer default'} (default)`);
  for (const b of resolved?.bed_types ?? []) addOption(bed, b, b);
  bed.value = (settings.bed_type as string) ?? '';
  bed.disabled = !resolved;
  bed.addEventListener('change', () => setPrinter('bed_type', bed.value || undefined));
  // Only printers with several plate types offer a choice (as in OrcaSlicer).
  if (!resolved || resolved.bed_types.length) printer.append(labeled('Bed', bed, true));

  if (resolved) {
    const info = el('div', 'sp-info');
    const area = resolved.printable_area;
    let size = '';
    if (area && area.length) {
      const xs = area.map(p => p[0]), ys = area.map(p => p[1]);
      size = `${fmt(Math.max(...xs) - Math.min(...xs))} × ${fmt(Math.max(...ys) - Math.min(...ys))}`;
      if (resolved.printable_height) size += ` × ${fmt(resolved.printable_height)}`;
      size += ' mm, ';
    }
    info.textContent = `${size}nozzle ${fmt(resolved.nozzle_diameter)} mm`;
    printer.append(info);
  }
  const status = el('div', 'sp-status');
  printer.append(status);
  root.append(printer);
  setStatus(statusText, statusIsError);

  // ---- Values ----
  for (const group of GROUPS) {
    const g = el('div', 'sp-group');
    g.append(el('div', 'sp-group-title', group.title));
    for (const f of group.fields) g.append(fieldRow(f));
    root.append(g);
  }

  root.scrollTop = scrollTop;
}

// ---- Printer: vendor -> model -> nozzle ----

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Nozzle to pick when the model changes: the same size as before, else 0.4, else the first. */
function pickNozzle(options: MachineEntry[], previous: string | undefined): MachineEntry {
  return options.find(m => m.nozzle === previous)
    ?? options.find(m => m.nozzle === '0.4')
    ?? options[0];
}

function machineSelects(): HTMLElement[] {
  const current = machines.find(m => m.name === settings.machine);
  const vendor = el('select', 'sp-input') as HTMLSelectElement;
  const model = el('select', 'sp-input') as HTMLSelectElement;
  const nozzle = el('select', 'sp-input') as HTMLSelectElement;

  if (!machines.length) {
    // the list is still loading: show the printer in use
    for (const s of [vendor, model, nozzle]) s.disabled = true;
    addOption(model, '', settings.machine ?? 'Loading printers…');
    return [labeled('Vendor', vendor, true), labeled('Model', model, true), labeled('Nozzle', nozzle, true)];
  }

  const vendors = [...new Set(machines.map(m => m.vendor))].sort(byName);
  if (!current) addOption(vendor, '', '(choose)');
  for (const v of vendors) addOption(vendor, v, v);
  vendor.value = current?.vendor ?? '';

  const ofVendor = machines.filter(m => m.vendor === current?.vendor);
  const models = [...new Set(ofVendor.map(m => m.model))].sort(byName);
  for (const m of models) {
    // "Bambu Lab A1 mini" under "Bambu Lab" is shown as "A1 mini"
    const prefix = current!.vendor + ' ';
    addOption(model, m, m.startsWith(prefix) && m.length > prefix.length ? m.slice(prefix.length) : m);
  }
  model.value = current?.model ?? '';
  model.disabled = !current;

  const nozzles = ofVendor.filter(m => m.model === current?.model)
    .sort((a, b) => byName(a.nozzle, b.nozzle));
  for (const m of nozzles) addOption(nozzle, m.name, m.nozzle ? `${m.nozzle} mm` : '—');
  nozzle.value = current?.name ?? '';
  nozzle.disabled = nozzles.length <= 1;

  vendor.addEventListener('change', () => {
    const list = machines.filter(m => m.vendor === vendor.value);
    if (!list.length) return;
    const firstModel = [...new Set(list.map(m => m.model))].sort(byName)[0];
    setPrinter('machine', pickNozzle(list.filter(m => m.model === firstModel), current?.nozzle).name);
  });
  model.addEventListener('change', () => {
    setPrinter('machine', pickNozzle(ofVendor.filter(m => m.model === model.value), current?.nozzle).name);
  });
  nozzle.addEventListener('change', () => setPrinter('machine', nozzle.value));

  return [labeled('Vendor', vendor, true), labeled('Model', model, true), labeled('Nozzle', nozzle, true)];
}

function addOption(select: HTMLSelectElement, value: string, text: string): void {
  const o = el('option');
  o.value = value;
  o.textContent = text;
  select.append(o);
}

function labeled(label: string, control: HTMLElement, wide = false): HTMLElement {
  const row = el('div', wide ? 'sp-row sp-row-wide' : 'sp-row');
  row.append(el('label', 'sp-label', label), control);
  return row;
}

function fieldRow(f: Field): HTMLElement {
  const row = el('div', 'sp-row');
  row.dataset.key = f.key;
  const overridden = f.key in settings;
  row.classList.toggle('overridden', overridden);
  const label = el('label', 'sp-label', f.label);
  row.append(label);

  const base = resolved?.base_values ?? {};
  const source = overridden ? 'set here' : (resolved?.base_sources[f.key] ?? '');
  const control = el('div', 'sp-control');

  if (f.kind === 'bool') {
    const cb = el('input', 'sp-check') as HTMLInputElement;
    cb.type = 'checkbox';
    cb.checked = Boolean(overridden ? settings[f.key] : base[f.key]);
    cb.disabled = !resolved;
    cb.addEventListener('change', () => setValue(f.key, cb.checked));
    control.append(cb);
  } else if (f.kind === 'origin') {
    const [x, y] = currentOrigin();
    for (const [axis, value] of [['X', x], ['Y', y]] as const) {
      const inp = numberInput(f, value);
      inp.title = `${axis} (mm)`;
      inp.classList.add('sp-half');
      inp.addEventListener('change', () => {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v)) { render(); return; }
        const o = currentOrigin();
        setValue('origin', axis === 'X' ? [v, o[1]] : [o[0], v]);
      });
      control.append(inp);
    }
  } else {
    const value = overridden ? settings[f.key] : base[f.key];
    const inp = numberInput(f, value as number);
    inp.addEventListener('change', () => {
      if (inp.value.trim() === '') { setValue(f.key, undefined, true); return; }
      let v = parseFloat(inp.value);
      if (!Number.isFinite(v)) { render(); return; }
      if (f.min !== undefined) v = Math.max(f.min, v);
      if (f.max !== undefined) v = Math.min(f.max, v);
      if (String(v) !== inp.value) inp.value = fmt(v);
      setValue(f.key, v);
    });
    control.append(inp);
  }
  control.append(el('span', 'sp-unit', f.unit ?? ''));

  const reset = el('button', 'sp-reset', '↺') as HTMLButtonElement;
  reset.title = 'Back to the preset value';
  reset.style.visibility = overridden ? 'visible' : 'hidden';
  reset.addEventListener('click', () => setValue(f.key, undefined, true));
  control.append(reset);

  row.title = source ? `${f.key}: ${source}` : f.key;
  row.append(control);
  return row;
}

function numberInput(f: Field, value: number | undefined): HTMLInputElement {
  const inp = el('input', 'sp-input sp-number') as HTMLInputElement;
  inp.type = 'number';
  if (f.step !== undefined) inp.step = String(f.step);
  if (f.min !== undefined) inp.min = String(f.min);
  if (f.max !== undefined) inp.max = String(f.max);
  inp.value = value === undefined || value === null ? '' : fmt(value);
  inp.disabled = !resolved;
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
  return inp;
}
