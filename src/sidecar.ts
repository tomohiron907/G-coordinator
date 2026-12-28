import { invoke } from '@tauri-apps/api/core';

/** Settings file of the app: only what the user chose or changed (gcoordinator 1.x format). */
export type Settings = Record<string, unknown> & { machine?: string; filament?: string; bed_type?: string };

export interface SettingRow {
  key: string;
  value: unknown;
  unit: string;
  source: string;
  preset: unknown;
}

/** A printer, split for choosing vendor -> model -> nozzle. */
export interface MachineEntry {
  name: string;
  vendor: string;
  model: string;
  nozzle: string;
}

export interface MachineInfo {
  name: string;
}

export interface Resolved {
  rows: SettingRow[];
  base_values: Record<string, unknown>;
  base_sources: Record<string, string>;
  filament_short: string | null;
  filaments: string[];
  /** Plate types to choose from; empty when the printer has a single plate (as in OrcaSlicer). */
  bed_types: string[];
  printable_area: [number, number][] | null;
  printable_height: number | null;
  origin: [number, number];
  nozzle_diameter: number;
  machine: MachineInfo;
  stdout?: string;
}

export interface Problem {
  code: string;
  message: string;
  count: number;
  path: number | null;
  point: number | null;
}

export interface Report {
  machine: string;
  filament: string;
  paths: number;
  points: number;
  layers: number;
  size: [number, number, number];
  time: string;
  time_s: number;
  filament_mm: number;
  filament_g: number;
  errors: Problem[];
  warnings: Problem[];
  ok: boolean;
}

export interface RunResult {
  stdout: string;
  path_lengths: number[];
  coords_b64: string;
  travel_path_lengths: number[];
  travel_coords_b64: string;
  nozzleSize: number;
  pickle_b64: string;
  /** Per point: mm/s and mm of filament per mm of path; absent when the settings make no G-code. */
  speed_b64?: string;
  extrusion_b64?: string;
}

export interface ExportResult {
  stdout: string;
  report: Report;
  path: string;
}

/** A failed sidecar request: the error text, and anything the script printed. */
export class SidecarError extends Error {
  stdout: string;
  report?: Report;
  constructor(message: string, stdout = '', report?: Report) {
    super(message);
    this.stdout = stdout;
    this.report = report;
  }
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await invoke<Record<string, unknown>>('sidecar', { request: { command, ...args } });
  if (!result.success) {
    throw new SidecarError(String(result.error ?? 'unknown error'), String(result.stdout ?? ''),
      result.report as Report | undefined);
  }
  return result as unknown as T;
}

export const sidecar = {
  run: (code: string, settings: Settings, cwd: string | null) =>
    call<RunResult>('run', { code, settings, cwd }),
  export: (pickle_b64: string, settings: Settings, path: string) =>
    call<ExportResult>('export', { pickle_b64, settings, path }),
  machines: () => call<{ machines: MachineEntry[] }>('machines').then(r => r.machines),
  resolve: (settings: Settings) => call<Resolved>('resolve', { settings }),
  completion: () => call<Record<string, unknown>>('completion'),
};
