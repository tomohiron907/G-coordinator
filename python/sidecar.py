#!/usr/bin/env python3
"""
G-coordinator sidecar (gcoordinator 1.x).

Reads one JSON request {"command": "...", ...} on stdin and writes one JSON
response on stdout. Every response has "success"; failures carry "error".

Commands
    run              execute the user's script, return the preview data and a pickle of the paths
    export           write G-code (.gcode or Bambu Lab .gcode.3mf) from the pickle, with its report
    machines         names of every printer (OrcaSlicer index + custom printers)
    resolve          settings in effect, filament / bed choices, bed shape, start/end G-code
    completion       names, signatures and docs of gcoordinator / numpy for the editor
"""
import base64
import io
import json
import os
import pickle
import re
import shutil
import sys
import tempfile
import traceback
import warnings



def _settings_module():
    from gcoordinator import settings as s
    return s


def _clean_settings(settings):
    """Drop keys gcoordinator does not know (e.g. left over from older app versions)."""
    known = _settings_module().SETTINGS
    return {k: v for k, v in (settings or {}).items() if k in known and v is not None}


class _Capture:
    """Collect print() output and warnings of user code."""

    def __init__(self):
        self.buf = io.StringIO()

    def __enter__(self):
        self._stdout, self._stderr = sys.stdout, sys.stderr
        sys.stdout = sys.stderr = self.buf
        self._showwarning = warnings.showwarning
        warnings.showwarning = self._warn
        self._filters = warnings.filters[:]
        warnings.simplefilter("default")
        return self

    def _warn(self, message, category, filename, lineno, file=None, line=None):
        where = f" (line {lineno})" if filename == "<user_code>" else ""
        self.buf.write(f"Warning: {message}{where}\n")

    def __exit__(self, *exc):
        sys.stdout, sys.stderr = self._stdout, self._stderr
        warnings.showwarning = self._showwarning
        warnings.filters[:] = self._filters
        return False

    @property
    def text(self):
        return self.buf.getvalue()


def _user_traceback():
    """The traceback without the sidecar's own frames."""
    etype, value, tb = sys.exc_info()
    while tb is not None and tb.tb_frame.f_code.co_filename != "<user_code>":
        tb = tb.tb_next
    if tb is None:
        return "".join(traceback.format_exception_only(etype, value))
    return "".join(traceback.format_exception(etype, value, tb))


# ---------------------------------------------------------------------------
# run
# ---------------------------------------------------------------------------

def cmd_run(req):
    import msgpack
    import gcoordinator as gc  # noqa: F401  (import errors surface here, not in user code)

    code = req["code"]
    settings = _clean_settings(req.get("settings"))
    script_dir = req.get("cwd")

    nozzle = 0.4
    try:
        nozzle = gc.resolve_settings(settings).values["nozzle_diameter"] or 0.4
    except Exception:
        pass

    work_dir = tempfile.mkdtemp(prefix="gcoord_")
    msgpack_file = os.path.join(work_dir, "export.msgpack")
    pickle_file = os.path.join(work_dir, "export.pkl")
    old_dir = os.getcwd()
    # Relative paths in the script (open("data.csv"), gcode.save("x.gcode")) are
    # relative to the script's folder; untitled scripts run in a temporary folder.
    run_dir = script_dir if script_dir and os.path.isdir(script_dir) else work_dir
    os.environ["GCOORDINATOR_EXPORT_FILE"] = msgpack_file
    os.environ["GCOORDINATOR_PICKLE_FILE"] = pickle_file
    error = None
    try:
        os.chdir(run_dir)
        if run_dir not in sys.path:
            sys.path.insert(0, run_dir)
        with _Capture() as cap:
            try:
                exec(compile(code, "<user_code>", "exec"), {"__name__": "__main__"})
            except SystemExit:
                pass
            except Exception:
                error = _user_traceback()
        stdout = cap.text

        if error:
            return {"success": False, "stdout": stdout, "error": error}
        if not os.path.exists(msgpack_file):
            return {"success": False, "stdout": stdout,
                    "error": "gc.preview(paths) was not called: add it at the end of the script "
                             "to show the paths and export G-code."}
        with open(msgpack_file, "rb") as f:
            data = msgpack.unpackb(f.read(), raw=False)
        with open(pickle_file, "rb") as f:
            pickle_bytes = f.read()
        pickle_b64 = base64.b64encode(pickle_bytes).decode()
        result = {
            "success": True,
            "stdout": stdout,
            "path_lengths": data["path_lengths"],
            "coords_b64": base64.b64encode(data["coords"]).decode(),
            "travel_path_lengths": data["travel_path_lengths"],
            "travel_coords_b64": base64.b64encode(data["travel_coords"]).decode(),
            "nozzleSize": nozzle,
            "pickle_b64": pickle_b64,
        }
        result.update(_point_values(pickle_bytes, settings, data["path_lengths"]))
        return result
    finally:
        os.environ.pop("GCOORDINATOR_EXPORT_FILE", None)
        os.environ.pop("GCOORDINATOR_PICKLE_FILE", None)
        os.chdir(old_dir)
        shutil.rmtree(work_dir, ignore_errors=True)


def _point_values(pickle_bytes, settings, path_lengths):
    """Each point's speed (mm/s) and extrusion (mm of filament per mm of path), as the
    G-code would have them with these settings, for coloring the preview; {} when the
    paths make no G-code with them (the export says why)."""
    import numpy as np
    import gcoordinator as gc
    from gcoordinator._viewer import point_values
    from gcoordinator.path import flatten

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            gcode = gc.GCode(flatten(pickle.loads(pickle_bytes)), settings)
            speed, extrusion = point_values(gcode)
    except Exception:
        return {}
    if [len(v) for v in speed] != list(path_lengths):
        return {}
    b64 = lambda arrays: base64.b64encode(
        np.concatenate(arrays).astype("<f4").tobytes()).decode() if arrays else ""
    return {"speed_b64": b64(speed), "extrusion_b64": b64(extrusion)}


# ---------------------------------------------------------------------------
# export
# ---------------------------------------------------------------------------

def cmd_export(req):
    import gcoordinator as gc

    paths = pickle.loads(base64.b64decode(req["pickle_b64"]))
    settings = _clean_settings(req.get("settings"))
    out_path = req["path"]

    with _Capture() as cap:
        gcode = gc.GCode(paths, settings)
        report = gcode.report()
        if report["errors"]:
            return {"success": False, "stdout": cap.text, "report": report,
                    "error": "\n".join(e["message"] for e in report["errors"])}
        gcode.save(out_path)
    return {"success": True, "stdout": cap.text, "report": report, "path": out_path}


# ---------------------------------------------------------------------------
# settings and printers
# ---------------------------------------------------------------------------

# "0.4 nozzle", "(0.4 nozzle)", "0.4mm Nozzle", "0.4 HF nozzle", "0.4 Hardened Steel nozzle"
_NOZZLE_RE = re.compile(r"\s*\(?\b(\d+\.\d+)\s*(?:mm\s*)?((?:[A-Za-z-]+\s+){0,2}?)nozzle\b\)?", re.I)
_TRAILING_SIZE_RE = re.compile(r"\s+(\d+\.\d+)$")          # "Goofoo Velo+ Tool 0.4"
_VENDOR_NAMES = {"BBL": "Bambu Lab"}


def split_machine_name(name):
    """(model, nozzle label) of a printer name, e.g. "Creality K1 (0.4 nozzle)" -> ("Creality K1", "0.4")."""
    m = _NOZZLE_RE.search(name)
    if m:
        nozzle = (m.group(1) + " " + m.group(2)).strip()
        model = name[:m.start()] + " " + name[m.end():]
    else:
        m = _TRAILING_SIZE_RE.search(name)
        if not m:
            return name, ""
        nozzle, model = m.group(1), name[:m.start()]
    model = re.sub(r"\s+-\s*$|^\s*-\s+", "", model.strip())
    return re.sub(r"\s{2,}", " ", model).strip(), nozzle


def cmd_machines(req):
    """Every printer, as {name, vendor, model, nozzle}, for choosing vendor -> model -> nozzle."""
    import gcoordinator as gc
    from gcoordinator.machines import orca

    index = orca.load_index()["machines"]
    out = []
    for name in gc.list_machines():
        entry = index.get(name)
        if entry is not None:
            vendor = _VENDOR_NAMES.get(entry["vendor"], entry["vendor"])
            model, nozzle = split_machine_name(name)
        else:                                   # defined with machine.json
            vendor, model, nozzle = "Custom", name, ""
        out.append({"name": name, "vendor": vendor, "model": model, "nozzle": nozzle})
    return {"success": True, "machines": out}


def cmd_resolve(req):
    import gcoordinator as gc
    settings = _clean_settings(req.get("settings"))
    with _Capture() as cap:
        resolved = gc.resolve_settings(settings)
        # the presets alone (no values from the settings), to show what "reset" gives
        base = gc.resolve_settings({k: settings[k] for k in ("machine", "filament", "bed_type")
                                    if k in settings})
    profile = resolved.machine
    name = profile.name
    try:
        filaments = profile.filament_names()
    except Exception:
        filaments = []
    area = profile.printable_area_gcode()
    # OrcaSlicer offers a choice of plate only on Bambu Lab printers and on printers whose
    # profile sets support_multi_bed_types (Plater.cpp); the others use their default plate.
    from gcoordinator.machines import orca
    compat = orca.load_index()["machines"].get(profile.compat_name or "", {})
    multi_bed = compat.get("vendor") == "BBL" or str(profile.machine.get("support_multi_bed_types", "0")) in ("1", "true", "True")
    return {
        "success": True,
        "stdout": cap.text,
        "rows": resolved.rows(),
        "base_values": base.values,
        "base_sources": {k: base.sources[k] for k in base.values},
        "filament_short": _short_filament(resolved.filament_name),
        "filaments": filaments,
        "bed_types": gc.list_bed_types() if multi_bed else [],
        "printable_area": [list(p) for p in area] if area else None,
        "printable_height": profile.printable_height,
        "origin": [resolved.values["x_origin"], resolved.values["y_origin"]],
        "nozzle_diameter": resolved.values["nozzle_diameter"],
        "machine": {"name": name},
    }


def _short_filament(full_name):
    if not full_name:
        return None
    from gcoordinator.machines import orca
    return orca.short_filament_name(full_name)


# ---------------------------------------------------------------------------
# completion
# ---------------------------------------------------------------------------

def cmd_completion(req):
    import inspect

    def extract(obj, depth=0):
        items = []
        for name in dir(obj):
            if name.startswith('_'):
                continue
            try:
                member = getattr(obj, name)
            except Exception:
                continue
            if inspect.isclass(member):
                kind = 'class'
            elif callable(member):
                kind = 'function'
            else:
                kind = 'value'
            sig = doc = None
            try:
                sig = str(inspect.signature(member))
            except Exception:
                pass
            try:
                doc = (inspect.getdoc(member) or '')[:600]
            except Exception:
                pass
            entry = {'name': name, 'kind': kind, 'signature': sig, 'doc': doc}
            if inspect.isclass(member) and depth == 0 and member.__module__.startswith('gcoordinator'):
                entry['members'] = extract(member, depth=1)
            items.append(entry)
        return items

    result = {"success": True}
    try:
        import gcoordinator as gc
        result['gc'] = [i for i in extract(gc) if i['kind'] != 'value' or i['name'] in ('machines',)]
        from gcoordinator.settings import PATH_SETTINGS, SETTINGS
        result['path_settings'] = [
            {'name': k, 'unit': SETTINGS[k][1], 'doc': SETTINGS[k][2]} for k in PATH_SETTINGS
        ]
    except ImportError:
        pass
    try:
        import numpy as np
        result['np'] = [i for i in extract(np) if i['kind'] in ('function', 'class')]
    except ImportError:
        pass
    return result


COMMANDS = {
    "run": cmd_run,
    "export": cmd_export,
    "machines": cmd_machines,
    "resolve": cmd_resolve,
    "completion": cmd_completion,
}


def main():
    out = sys.stdout
    try:
        # The app sends UTF-8; sys.stdin would decode it with the system's code page on Windows.
        req = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
        command = req.get("command")
        if command not in COMMANDS:
            raise ValueError(f"unknown command {command!r}")
        result = COMMANDS[command](req)
    except Exception as e:
        result = {"success": False, "error": f"{type(e).__name__}: {e}",
                  "traceback": traceback.format_exc()}
    out.write(json.dumps(result, default=_json_default) + "\n")
    out.flush()


def _json_default(o):
    try:
        import numpy as np
        if isinstance(o, np.generic):
            return o.item()
        if isinstance(o, np.ndarray):
            return o.tolist()
    except ImportError:
        pass
    if isinstance(o, tuple):
        return list(o)
    raise TypeError(f"{type(o).__name__} is not JSON serializable")


if __name__ == "__main__":
    main()
