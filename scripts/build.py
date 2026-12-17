"""Convert the sample KiCad fabrication set into board-local drawing paths."""

from collections import OrderedDict
from math import atan2, cos, hypot, pi, sin
from pathlib import Path
from zipfile import ZipFile
import argparse
import base64
import gzip
import json
import re

SAMPLE_LAYERS = {
    "top-copper": "F_Cu.gbr",
    "bottom-copper": "B_Cu.gbr",
    "silk": "F_Silkscreen.gbr",
    "paste": "F_Paste.gbr",
}
WORDS = re.compile(r"([XYIJ])([+-]?\d+)")


def num(value):
    return f"{value:.4f}".rstrip("0").rstrip(".") or "0"


def circle(x, y, r):
    start, end, yy = num(x - r), num(x + r), num(y)
    rr = num(r)
    return f"M{start} {yy}a{rr} {rr} 0 1 0 {num(2*r)} 0a{rr} {rr} 0 1 0 {num(-2*r)} 0Z"


def capsule(x, y, w, h):
    r = min(w, h) / 2
    return rounded_rect(x, y, w, h, r)


def rounded_rect(x, y, w, h, r):
    left, right, top, bottom = x - w / 2, x + w / 2, y - h / 2, y + h / 2
    if r == 0:
        return f"M{num(left)} {num(top)}H{num(right)}V{num(bottom)}H{num(left)}Z"
    a = f"A{num(r)} {num(r)} 0 0 1 "
    return (
        f"M{num(left+r)} {num(top)}H{num(right-r)}{a}{num(right)} {num(top+r)}"
        f"V{num(bottom-r)}{a}{num(right-r)} {num(bottom)}"
        f"H{num(left+r)}{a}{num(left)} {num(bottom-r)}"
        f"V{num(top+r)}{a}{num(left+r)} {num(top)}Z"
    )


def flash(aperture, x, y):
    kind, args = aperture
    if kind == "C":
        return circle(x, y, args[0] / 2)
    if kind == "O":
        return capsule(x, y, *args[:2])
    if kind == "R":
        return rounded_rect(x, y, *args[:2], 0)
    if kind == "RoundRect" and len(args) == 10 and args[-1] == 0:
        r, *corners, _ = args
        xs, ys = corners[::2], corners[1::2]
        if len(set(xs)) == len(set(ys)) == 2:
            return rounded_rect(x, y, max(xs) - min(xs) + 2*r, max(ys) - min(ys) + 2*r, r)
    raise ValueError(f"Unsupported sample aperture {kind} {args}")


def outline_bounds(source):
    if "%FSLAX46Y46" not in source or "%MOMM" not in source:
        raise ValueError("Expected millimeter Gerbers with KiCad 4.6 coordinates")
    points = [(int(x) / 1e6, int(y) / 1e6) for x, y in re.findall(r"X(-?\d+)Y(-?\d+)D0[12]", source)]
    xs, ys = zip(*points)
    bounds = min(xs), min(ys), max(xs), max(ys)
    corners = {(x, y) for x in (bounds[0], bounds[2]) for y in (bounds[1], bounds[3])}
    if set(points) != corners or points[0] != points[-1] or len(points) != 5:
        raise ValueError("This sample conversion expects a rectangular outline")
    return bounds


def arc_path(old, new, i, j, clockwise, plot):
    cx, cy = old[0] + i, old[1] + j
    radius = hypot(i, j)
    if radius < 1e-7:
        return "L" + plot(*new)
    start = atan2(old[1] - cy, old[0] - cx)
    end = atan2(new[1] - cy, new[0] - cx)
    delta = ((start - end) if clockwise else (end - start)) % (2 * pi)
    rr = num(radius)
    sweep = int(clockwise)
    if hypot(new[0] - old[0], new[1] - old[1]) < 1e-6:
        mid = cx + radius * cos(start + pi), cy + radius * sin(start + pi)
        return f"A{rr} {rr} 0 0 {sweep} {plot(*mid)}A{rr} {rr} 0 0 {sweep} {plot(*new)}"
    return f"A{rr} {rr} 0 {int(delta > pi)} {sweep} {plot(*new)}"


def gerber(source, bounds):
    if "%FSLAX46Y46" not in source or "%MOMM" not in source:
        raise ValueError("Expected millimeter Gerbers with KiCad 4.6 coordinates")
    min_x, _, _, max_y = bounds

    def plot(x, y):
        return f"{num(x-min_x)} {num(max_y-y)}"

    apertures = {}
    batches = []
    batch = OrderedDict()
    old = (0, 0)
    dark, interpolation, operation = True, 1, 2
    selected = None
    region = None

    def save_batch():
        batches.extend([dark, width, "".join(paths)] for width, paths in batch.items())
        batch.clear()

    for block in source.split("%"):
        if block.lstrip().startswith("AM"):
            if not block.lstrip().startswith("AMRoundRect*"):
                raise ValueError("Unexpected aperture macro")
            continue
        for command in (line.strip() for line in block.split("*")):
            if not command or command.startswith(("G04", "TF", "TA", "TD", "TO", "FS", "MO", "M02", "G75")):
                continue
            if command.startswith("LP"):
                save_batch()
                dark = command == "LPD"
                continue
            match = re.fullmatch(r"ADD(\d+)([A-Za-z]+),([\d.Xx+-]+)", command)
            if match:
                number, shape, args = match.groups()
                apertures[int(number)] = shape, list(map(float, re.split("[Xx]", args)))
                continue
            if command == "G36":
                region = []
                continue
            if command == "G37":
                if region:
                    batch.setdefault(0, []).append("".join(region) + "Z")
                region = None
                continue
            mode = re.match(r"G0?([123])(?=[XYIJ]|$)", command)
            if mode:
                interpolation = int(mode[1])
                command = command[mode.end():]
                if not command:
                    continue
            d = re.search(r"D(\d+)$", command)
            if d and int(d[1]) >= 10:
                selected = apertures[int(d[1])]
                continue
            if d:
                operation = int(d[1])
            words = {k: int(v)/1e6 for k, v in WORDS.findall(command)}
            if not words:
                raise ValueError(f"Unexpected sample Gerber instruction {command!r}")
            current = (words.get("X", old[0]), words.get("Y", old[1]))
            if operation == 2 and region is not None:
                if region:
                    region.append("Z")
                region.append("M" + plot(*current))
            elif operation == 1:
                part = ("L" + plot(*current) if interpolation == 1 else
                        arc_path(old, current, words.get("I", 0), words.get("J", 0), interpolation == 2, plot))
                if region is None:
                    if selected[0] != "C":
                        raise ValueError("Only circular stroke apertures are used on this sample")
                    batch.setdefault(selected[1][0], []).append("M" + plot(*old) + part)
                else:
                    region.append(part)
            elif operation == 3:
                batch.setdefault(-1, []).append(flash(selected, current[0] - min_x, max_y - current[1]))
            old = current
    save_batch()
    return batches


def drills(source, bounds):
    min_x, _, _, max_y = bounds
    sizes, current, holes = {}, None, []
    for line in source.splitlines():
        tool = re.fullmatch(r"T(\d+)(?:C([\d.]+))?", line)
        if tool:
            current = tool[1]
            if tool[2]:
                sizes[current] = float(tool[2])
            continue
        xy = re.fullmatch(r"X(-?[\d.]+)Y(-?[\d.]+)", line)
        if xy:
            holes.append([round(float(xy[1])-min_x, 4), round(max_y-float(xy[2]), 4), sizes[current]])
        elif line.startswith(("X","Y")):
            raise ValueError(f"Unexpected sample drill instruction {line!r}")
    return holes


def encode(data):
    return base64.b64encode(data).decode("ascii")


def script_json(value):
    return json.dumps(value, separators=(",", ":")).replace("<", "\\u003c")


def offline_schematic(root, full_resources):
    """Use a self-contained iframe for file URLs, where ES module imports are restricted."""
    directory = root / "schematic"
    vendor = directory / "vendor" / "pdfjs"
    resources = {"worker": encode((vendor / "build/pdf.worker.min.mjs").read_bytes())}
    licenses = [vendor / "LICENSE"]
    if full_resources:
        for key, folder in (("cMapUrl", "cmaps"), ("standardFontDataUrl", "standard_fonts"), ("wasmUrl", "wasm")):
            resources[key] = {}
            for asset in sorted((vendor / folder).iterdir()):
                if asset.name.startswith("LICENSE"):
                    licenses.append(asset)
                else:
                    resources[key][asset.name] = encode(asset.read_bytes())
    module = encode((vendor / "build/pdf.min.mjs").read_bytes())
    script = (directory / "viewer.js").read_text(encoding="utf-8").replace(
        "./vendor/pdfjs/build/pdf.min.mjs", "data:text/javascript;base64," + module
    )
    style = (directory / "viewer.css").read_text(encoding="utf-8")
    page = (directory / "index.html").read_text(encoding="utf-8")
    page = page.replace('<link rel="stylesheet" href="./viewer.css">', f"<style>{style}</style>")
    page = page.replace(
        '<script type="module" src="./viewer.js"></script>',
        f'<script id="pdf-resources" type="application/json">{script_json(resources)}</script>'
        f'<script type="module">{script}</script>',
    )
    notices = "\n".join(file.read_text(encoding="utf-8") for file in licenses)
    page += "<!--" + notices.replace("-->", "-- >") + "-->"
    return encode(gzip.compress(page.encode("utf-8"), mtime=0))


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description="Build PCB Workbench or a local project with embedded source files.")
    parser.add_argument("--gerbers", type=Path, help="Gerber ZIP")
    parser.add_argument("--schematic", type=Path, help="Schematic PDF")
    parser.add_argument("--title")
    parser.add_argument("--output", type=Path, help="HTML file for the portable viewer")
    args = parser.parse_args()
    project = None
    if args.gerbers or args.schematic:
        if not args.output or args.output.resolve().is_relative_to(root):
            parser.error("Choose --output outside the public repository. This file contains the project sources.")
        files = [path for path in (args.gerbers, args.schematic) if path]
        project = {
            "title": args.title or files[0].stem,
            "files": [{"name": path.name, "data": encode(path.read_bytes())} for path in files],
        }
    with ZipFile(root / "samples" / "dc-motor-driver.zip") as public_board:
        files = {Path(name).name: name for name in public_board.namelist() if "/Gerber/" in name}

        def read(suffix):
            return public_board.read(files["DC_Motor-" + suffix]).decode("ascii")

        bounds = outline_bounds(read("Edge_Cuts.gbr"))
        specs = json.loads(read("job.gbrjob"))["GeneralSpecs"]
        board = {
            "w": round(bounds[2] - bounds[0], 4),
            "h": round(bounds[3] - bounds[1], 4),
            "thickness": specs["BoardThickness"],
            "copperLayers": specs["LayerNumber"],
            "layers": {name: gerber(read(suffix), bounds) for name, suffix in SAMPLE_LAYERS.items()},
            "holes": drills(read("PTH.drl"), bounds) + drills(read("NPTH.drl"), bounds),
        }
        license_name = next(name for name in public_board.namelist() if name.endswith("/LICENSE") and name.count("/") == 1)
        sample_license = public_board.read(license_name).decode("utf-8")

    board_json = json.dumps(board, separators=(",", ":")).encode("utf-8")
    encoded = encode(gzip.compress(board_json, mtime=0))
    html = (root / "src" / "viewer.html").read_text(encoding="utf-8")
    for placeholder, value in {
        "__BOARD_DATA__": "" if project else encoded,
        "__PROJECT_ONLY__": script_json(project is not None),
        "__PORTABLE_VIEWER__": script_json(offline_schematic(root, bool(args.output))),
        "__PROJECT_DATA__": script_json(project),
        "__BOARD_LICENSE__": sample_license.replace("-->", "-- >"),
        "__GERBER_IMPORT__": (root / "src" / "gerber.js").read_text(encoding="utf-8"),
    }.items():
        if html.count(placeholder) != 1:
            raise ValueError(f"Expected one {placeholder} placeholder in src/viewer.html")
        html = html.replace(placeholder, value)
    output = args.output or root / "index.html"
    if output.suffix.lower() != ".html":
        parser.error("Use an .html output filename.")
    output.write_text(html, encoding="utf-8", newline="\n")
    print(f"Built {output}")


if __name__ == "__main__":
    main()
