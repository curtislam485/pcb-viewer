# PCB Workbench

PCB Workbench is a PCB viewer built with native browser graphics. It opens to a preloaded demo with toggleable fabrication layers, top and bottom views, a rotatable 3D bare board, and an exploded layer view. The portfolio can supply a public gallery at `../pcb-previews/gallery.json`.

## Run locally

Open `index.html` in a current browser. The sample and local imports work offline. **Import Gerbers** accepts a ZIP or individual fabrication exports. Include a closed outline, such as a KiCad `Edge_Cuts.gbr`, and the layers you want to inspect. Include Excellon drill files to show holes.

The importer supports common absolute RS-274X Gerbers and Excellon decimal coordinates or an explicit coordinate format. It also reads Altium exports with solid circle and center-line aperture macros using constant parameters and flashed Gerber X2 drill layers. CAD project files, general aperture macro expressions, panel repeats, and routed drill paths are outside the supported import format.

**Export public preview** creates `board.json` with reduced-resolution layer images and outline geometry for the gallery. Imports stay in the browser tab, and the export is saved locally.

## Schematic PDFs

The standalone viewer lives at `schematic/`. Serve the repository over HTTP to run it locally.

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open [the local schematic viewer](http://127.0.0.1:8000/schematic/). The viewer stays blank until you choose **Open PDF** or supply a project PDF in the URL. Local PDFs stay in the browser tab. **Close PDF** clears the sheet list and drawing.

Export your schematic as a single multi-page PDF with its internal sheet links enabled. Click a linked block to open its sheet. For Altium exports with nested sheet bookmarks and searchable port identifiers, click a port on a child sheet to return to its parent. **Back** follows your viewing history.

Scroll over a sheet to zoom at the pointer, with or without Ctrl. Drag the sheet to pan, or choose **Fit** to see the entire sheet. Scrolling outside the drawing area scrolls the page.

To publish a schematic, place the PDF on the same website as the viewer and pass its URL in the `pdf` parameter. For example, `schematic/?pdf=../projects/motor/schematic.pdf&title=Motor%20Controller` opens that project directly. A published PDF is accessible to visitors of the website.

The PDF renderer is [Mozilla PDF.js](https://github.com/mozilla/pdf.js) version 6.5.438, bundled locally with its [Apache 2.0 license](schematic/vendor/pdfjs/LICENSE).

## Edit and rebuild

Edit `src/viewer.html` or `src/gerber.js`, then regenerate the standalone page with Python 3.11 or newer.

```sh
python scripts/build.py
```

The build converts the bundled sample Gerber and drill files into drawing paths and embeds them with the importer in `index.html`.

## Sample board

`samples/dc-motor-driver.zip` contains the public fabrication files and license for the [DC motor driver by Kolicks](https://github.com/Kolicks/PCB_Driver_DC_Motor/tree/6df5d9f1c0fc2b6a840951c88762ce4393020451).
