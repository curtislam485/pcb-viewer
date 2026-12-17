# PCB Workbench

PCB Workbench shows a board and its schematic in one window. Switch between views without losing the active sheet, zoom, or board orientation.

## Run locally

Open `index.html` in a current browser. The bundled motor driver opens with board views only. Choose **Open project** and select the files for one project together. Each selection replaces the current project.

| Files selected | Available views |
| --- | --- |
| Gerber ZIP or individual fabrication exports | 2D Layers, 3D Board |
| One schematic PDF | Schematic |
| Gerbers and a PDF | 2D Layers, 3D Board, Schematic |

Include a closed outline, such as a KiCad `Edge_Cuts.gbr`, and the layers you want to inspect. Include Excellon drill files to show holes. The 3D view reconstructs a bare board from the Gerbers.

The importer supports common absolute RS-274X Gerbers and Excellon decimal coordinates or an explicit coordinate format. It also reads Altium exports with solid circle and center-line aperture macros using constant parameters and flashed Gerber X2 drill layers. CAD project files, general aperture macro expressions, panel repeats, and routed drill paths are outside the supported import format.

**Export public preview** creates `board.json` with reduced-resolution layer images and outline geometry for the gallery. Imports stay in the browser tab, and the export is saved locally.

## Portable project

Build a single HTML file that opens directly to one project and works offline. Omit either input to build a board-only or schematic-only viewer.

```sh
python scripts/build.py --gerbers ../board.zip --schematic ../sheets.pdf --title "Motor Controller" --output ../review.html
```

**Keep the file private if the designs are private.** It contains the original inputs. The build requires an output path outside this repository for project files.

## Web gallery

Serve `../pcb-previews/gallery.json` with a `boards` array of entries such as `{"id":"motor","title":"Motor Controller","schematic":true}`. Place the exported `motor.json` and the original `motor.pdf` beside the manifest. Omit `schematic` for a board alone or set `board` to `false` for a PDF alone. Only successfully opened files enable views. Open `?board=motor&embed=1` to hide the gallery and file picker. Anyone with access to the hosted PDF can download it.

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

After changing `src/viewer.html`, `src/gerber.js`, or the schematic viewer, regenerate the standalone page with Python 3.11 or newer.

```sh
python scripts/build.py
```

The build converts the bundled sample Gerber and drill files into drawing paths and embeds them with the importer in `index.html`.

## Sample board

`samples/dc-motor-driver.zip` contains the public fabrication files and license for the [DC motor driver by Kolicks](https://github.com/Kolicks/PCB_Driver_DC_Motor/tree/6df5d9f1c0fc2b6a840951c88762ce4393020451).
