# PCB Workbench

PCB Workbench is a read-only PCB viewer built with native browser graphics. It opens to a preloaded demo with toggleable fabrication layers, top and bottom views, a rotatable 3D bare board, and an exploded layer view.

## Run locally

Open `index.html` in a current browser. The page works offline.

## Edit and rebuild

Edit `src/viewer.html`, then regenerate the standalone page with Python 3.11 or newer.

```sh
python scripts/build.py
```

The build converts the bundled sample Gerber and drill files into drawing paths and embeds them in `index.html`. The converter currently supports the KiCad format and rectangular outline used by the demo.

## Sample board

`samples/dc-motor-driver.zip` contains the public fabrication files and license for the [DC motor driver by Kolicks](https://github.com/Kolicks/PCB_Driver_DC_Motor/tree/6df5d9f1c0fc2b6a840951c88762ce4393020451).
