const PcbImport = (() => {
  "use strict";

  const maxBytes = 64 * 1024 * 1024;
  const textDecoder = new TextDecoder();
  const exportName = /\.(gbrjob|gbr|ger|drl|xln|txt|gtl|gbl|gts|gbs|gto|gbo|gtp|gbp|gko|gm1|gml|g\d+)$/i;
  const basename = name => name.split(/[\\/]/).pop();
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const near = (a, b) => distance(a, b) < 0.02;
  const samePoint = (a, b) => distance(a, b) < 0.000001;
  const n = value => Number(value.toFixed(4));

  async function zipFiles(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const zip = new DataView(bytes.buffer);
    let end = bytes.length - 22;
    const start = Math.max(0, end - 65535);
    while (end >= start && zip.getUint32(end, true) !== 0x06054b50) end--;
    if (end < start || zip.getUint16(end + 4, true) || zip.getUint16(end + 6, true)) {
      throw new Error("Choose an ordinary, single-part Gerber ZIP.");
    }
    const count = zip.getUint16(end + 10, true);
    let offset = zip.getUint32(end + 16, true);
    let total = 0;
    const files = [];
    if (count > 512) throw new Error("The ZIP contains too many entries.");

    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || zip.getUint32(offset, true) !== 0x02014b50) throw new Error("The ZIP directory is damaged.");
      const flags = zip.getUint16(offset + 8, true);
      const method = zip.getUint16(offset + 10, true);
      const packed = zip.getUint32(offset + 20, true);
      const size = zip.getUint32(offset + 24, true);
      const nameLength = zip.getUint16(offset + 28, true);
      const local = zip.getUint32(offset + 42, true);
      const name = basename(textDecoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)));
      offset += 46 + nameLength + zip.getUint16(offset + 30, true) + zip.getUint16(offset + 32, true);
      if (!exportName.test(name) || name.startsWith(".")) continue;
      if (flags & 1) throw new Error("Password-protected ZIP files can’t be opened.");
      if (local + 30 > end || zip.getUint32(local, true) !== 0x04034b50) throw new Error("A ZIP entry is damaged.");
      const data = local + 30 + zip.getUint16(local + 26, true) + zip.getUint16(local + 28, true);
      total += size;
      if (data + packed > end || total > maxBytes) throw new Error("The expanded Gerber files are too large or incomplete.");
      const content = bytes.subarray(data, data + packed);
      if (method === 0) {
        if (packed !== size) throw new Error("A ZIP entry has the wrong size.");
        files.push({ name, text: textDecoder.decode(content) });
      } else if (method === 8) {
        const reader = new Blob([content]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
        const output = new Uint8Array(size);
        let written = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (written + value.length > size) {
            await reader.cancel();
            throw new Error("A ZIP entry has the wrong size.");
          }
          output.set(value, written);
          written += value.length;
        }
        if (written !== size) throw new Error("A ZIP entry ended early.");
        files.push({ name, text: textDecoder.decode(output) });
      } else {
        throw new Error("Use a standard deflated ZIP or choose the individual files.");
      }
    }
    return files;
  }

  function innerCopper(number) {
    return Number.isInteger(number) && number >= 2 && number <= 128 ? `inner-${number}-copper` : "inner-copper";
  }

  function layerFor({ name, text }) {
    if (/\.gbrjob$/i.test(name)) return "job";
    if (/\bM48\b/.test(text.slice(0, 2048))) return "drill";
    const functionMatch = text.match(/%TF\.FileFunction,([^*%]+)/i);
    if (functionMatch) {
      const [type, ...parts] = functionMatch[1].toLowerCase().split(",");
      const side = parts.includes("top") ? "top" : parts.some(s => s === "bot" || s === "bottom") ? "bottom" : "";
      if (type === "profile") return "outline";
      if ((type === "plated" || type === "nonplated") && parts.includes("drill")) return "gerber-drill";
      if (type === "copper") {
        if (side) return side + "-copper";
        return innerCopper(Number(parts[0]?.match(/^l(\d+)$/)?.[1]));
      }
      if (side && type === "soldermask") return side + "-mask";
      if (side && type === "legend") return side === "top" ? "silk" : "bottom-silk";
      if (side && type === "paste") return side === "top" ? "paste" : "bottom-paste";
      if (type === "other") return undefined;
    }
    const innerIndex = name.match(/(?:in(\d+)[_ .-]cu\b|\.g(\d+)$)/i);
    if (innerIndex) return innerCopper(Number(innerIndex[1] ?? innerIndex[2]) + 1);
    const naming = [
      [/edge[_ -]cuts|outline|\.g(?:ko|m1|ml)$/i, "outline"],
      [/f[_ .-]cu\b|\.gtl$/i, "top-copper"], [/b[_ .-]cu\b|\.gbl$/i, "bottom-copper"],
      [/f[_ .-]mask\b|\.gts$/i, "top-mask"], [/b[_ .-]mask\b|\.gbs$/i, "bottom-mask"],
      [/f[_ .-](?:silk(?:screen|s)?)\b|\.gto$/i, "silk"], [/b[_ .-](?:silk(?:screen|s)?)\b|\.gbo$/i, "bottom-silk"],
      [/f[_ .-]paste\b|\.gtp$/i, "paste"], [/b[_ .-]paste\b|\.gbp$/i, "bottom-paste"],
      [/\.(drl|xln)$/i, "drill"],
    ];
    return naming.find(([pattern]) => pattern.test(name))?.[1];
  }

  function coordinate(value, whole, decimals, trailing = false) {
    if (value.includes(".")) return Number(value);
    const sign = value.startsWith("-") ? -1 : 1;
    let digits = value.replace(/^[+-]/, "");
    if (trailing) digits = digits.padEnd(whole + decimals, "0");
    return sign * Number(digits) / 10 ** decimals;
  }

  function arc(from, to, offset, clock) {
    const center = [from[0] + offset[0], from[1] + offset[1]];
    const radius = distance(from, center);
    if (radius < 0.00001) return null;
    const start = Math.atan2(from[1] - center[1], from[0] - center[0]);
    const finish = Math.atan2(to[1] - center[1], to[0] - center[0]);
    const turn = 2 * Math.PI;
    const span = samePoint(from, to) ? turn : ((clock ? start - finish : finish - start) % turn + turn) % turn;
    return { center, radius, start, span, clock };
  }

  function onArc(shape, fraction) {
    const angle = shape.start + (shape.clock ? -1 : 1) * shape.span * fraction;
    return [shape.center[0] + Math.cos(angle) * shape.radius, shape.center[1] + Math.sin(angle) * shape.radius];
  }

  function gerber(text, isOutline = false) {
    const format = text.match(/%FS([LT])AX(\d)(\d)Y(\d)(\d)\*%/i);
    if (!format) throw new Error("Expected an absolute RS-274X Gerber file.");
    const scale = /%MOIN\*%|\bG70\*/i.test(text) ? 25.4 : 1;
    const units = (value, axis) => scale * coordinate(value, +format[axis === "X" ? 2 : 4], +format[axis === "X" ? 3 : 5], format[1] === "T");
    const apertures = new Map(), macros = new Map();
    const strokes = [];
    let dark = true, drawing = 2, interpolation = 1, aperture, region;
    let previous = [0, 0];

    for (const block of text.split("%")) {
      if (block.trimStart().startsWith("AM")) {
        const [name, ...primitives] = block.trim().split("*").map(command => command.trim()).filter(Boolean);
        macros.set(name.slice(2), primitives.filter(command => !/^0\s/.test(command)));
        continue;
      }
      for (const raw of block.split("*")) {
        let command = raw.trim();
        if (!command || /^(G04|TF|TA|TD|TO|FS|MO|G70$|G71$|G75$|G90$|M0[02]$)/.test(command)) continue;
        if (command === "LPD" || command === "LPC") {
          dark = command === "LPD";
          continue;
        }
        const add = command.match(/^ADD(\d+)([\w.-]+)(?:,([\d.Xx+-]+))?$/);
        if (add) {
          const params = add[3] ? add[3].split(/[Xx]/).map(Number) : [];
          const macro = macros.get(add[2]);
          apertures.set(+add[1], { kind: add[2], params, scale, macro });
          continue;
        }
        if (command === "G36") { region = []; continue; }
        if (command === "G37") {
          if (region?.length) strokes.push({ kind: "region", dark, segments: region });
          region = null;
          continue;
        }
        const mode = command.match(/^G0?([123])(?=[XYIJD]|$)/);
        if (mode) {
          interpolation = +mode[1];
          command = command.slice(mode[0].length);
          if (!command) continue;
        }
        const operation = command.match(/^(?:G54)?D(\d+)$/);
        if (operation && +operation[1] >= 10) {
          aperture = apertures.get(+operation[1]);
          continue;
        }
        if (operation && +operation[1] >= 1 && +operation[1] <= 3) {
          drawing = +operation[1];
          // A standalone D03 flashes at the current point, as used by Altium.
          if (drawing !== 3) continue;
        } else if (!/^(?:[XYIJ][+-]?(?:\d+\.?\d*|\.\d+))+(?:D0?[123])?$/.test(command)) {
          throw new Error("Unsupported Gerber instruction. Export standard KiCad-style Gerbers without panel repeats or transforms.");
        }
        const words = Object.fromEntries([...command.matchAll(/([XYIJD])([+-]?(?:\d+\.?\d*|\.\d+))/g)].map(m => [m[1], m[2]]));
        if (words.D) drawing = +words.D;
        const point = [words.X === undefined ? previous[0] : units(words.X, "X"), words.Y === undefined ? previous[1] : units(words.Y, "Y")];
        if (drawing === 1) {
          const curve = interpolation === 1 ? null : arc(previous, point, [units(words.I ?? "0", "X"), units(words.J ?? "0", "Y")], interpolation === 2);
          const segment = { from: previous, to: point, curve };
          if (region) {
            if (!region.length) region.push({ move: previous });
            region.push(segment);
          } else {
            if (!isOutline && aperture?.kind !== "C") throw new Error("This viewer supports strokes made with circular Gerber apertures.");
            strokes.push({ kind: "stroke", dark, width: (aperture?.params[0] ?? 0.05) * scale, segment });
          }
        } else if (drawing === 2 && region) {
          region.push({ move: point });
        } else if (drawing === 3) {
          if (!aperture) throw new Error("A Gerber flash is missing its aperture.");
          strokes.push({ kind: "flash", dark, point, aperture });
        }
        previous = point;
        if (strokes.length + (region?.length ?? 0) > 500000) throw new Error("This Gerber is too complex to preview.");
      }
    }
    return strokes;
  }

  function contours(strokes) {
    const pieces = strokes.flatMap(op => op.kind === "stroke" ? [op.segment] : []);
    if (pieces.length === 0 || pieces.length > 6000) throw new Error("The board outline must contain connected edges.");
    const loops = [];
    while (pieces.length) {
      const first = pieces.pop();
      let end = first.to;
      const loop = [first.from];
      const append = (segment, reverse) => {
        if (segment.curve) {
          const steps = Math.max(3, Math.ceil(segment.curve.span / (Math.PI / 32)));
          for (let i = 1; i < steps; i++) loop.push(onArc(segment.curve, reverse ? 1 - i / steps : i / steps));
        }
        loop.push(reverse ? segment.from : segment.to);
      };
      append(first, false);
      while (!near(loop[0], end)) {
        const next = pieces.findIndex(segment => near(segment.from, end) || near(segment.to, end));
        if (next < 0) throw new Error("The profile contains an open path. Check the board Edge.Cuts export.");
        const segment = pieces.splice(next, 1)[0];
        const reverse = !near(segment.from, end);
        append(segment, reverse);
        end = reverse ? segment.from : segment.to;
      }
      loop.pop();
      if (loop.length < 3) throw new Error("The profile does not enclose a board.");
      loops.push(loop);
    }
    return loops;
  }

  function circlePath(x, y, r) {
    return `M${n(x-r)} ${y}a${n(r)} ${n(r)} 0 1 1 ${n(2*r)} 0a${n(r)} ${n(r)} 0 1 1 ${n(-2*r)} 0Z`;
  }

  function macroPath(macro, [x, y], scale, plot) {
    if (!macro.length || macro.length > 64) throw new Error("Unsupported Gerber aperture macro.");
    return macro.map(command => {
      const fields = command.split(",").map(value => value.trim());
      if (!fields.every(value => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value))) {
        throw new Error("Only constant circle and center-line aperture primitives are supported.");
      }
      const [type, exposure, width, ...params] = fields.map(Number);
      const circle = type === 1 && (params.length === 2 || params.length === 3);
      const rectangle = type === 21 && params.length === 4;
      if (exposure !== 1 || (!circle && !rectangle) || !fields.every(value => Number.isFinite(Number(value)))) {
        throw new Error("Only solid circle and center-line aperture primitives are supported.");
      }
      const [height, cx, cy, rotation = 0] = circle ? [width, ...params] : params;
      const theta = rotation * Math.PI / 180;
      const c = Math.cos(theta), s = Math.sin(theta);
      const point = (dx, dy) => plot([x + scale * (dx*c - dy*s), y + scale * (dx*s + dy*c)]);
      if (circle) return circlePath(...point(cx, cy), width * scale / 2);
      const hw = width / 2, hh = height / 2;
      return "M" + [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]]
        .map(([dx, dy]) => point(cx + dx, cy + dy).join(" ")).join("L") + "Z";
    }).join("");
  }

  function flash(op, plot) {
    const [x, y] = op.point;
    const { kind, scale, params, macro } = op.aperture;
    if (macro && !params.length) return macroPath(macro, op.point, scale, plot);
    const sizes = params.map(value => value * scale);
    const [centerX, centerY] = plot([x, y]);
    if (kind === "C") return circlePath(centerX, centerY, sizes[0] / 2);
    if (kind === "P") {
      const sides = params[1], angle = (params[2] ?? 0) * Math.PI / 180;
      if (!Number.isInteger(sides) || sides < 3 || sides > 12) throw new Error("Invalid polygon aperture.");
      return Array.from({ length: sides }, (_, i) => {
        const theta = angle - 2 * Math.PI * i / sides;
        return (i ? "L" : "M") + plot([x + sizes[0] / 2 * Math.cos(theta), y + sizes[0] / 2 * Math.sin(theta)]).join(" ");
      }).join("") + "Z";
    }
    let width, height, radius, corners;
    if (kind === "RoundRect" && params.length >= 9) {
      radius = sizes[0];
      corners = [1, 3, 5, 7].map(i => plot([x + sizes[i], y + sizes[i + 1]]));
    } else if (kind === "R" || kind === "O") {
      [width, height] = sizes;
      radius = kind === "O" ? Math.min(width, height) / 2 : 0;
      const hx = Math.max(0.00001, width / 2 - radius), hy = Math.max(0.00001, height / 2 - radius);
      corners = [[centerX-hx,centerY-hy],[centerX+hx,centerY-hy],[centerX+hx,centerY+hy],[centerX-hx,centerY+hy]];
    } else {
      throw new Error("An aperture macro is outside the supported Gerber format.");
    }
    const area = corners.reduce((sum, point, i) => {
      const next = corners[(i + 1) % corners.length];
      return sum + (point[0] * next[1] - next[0] * point[1]);
    }, 0);
    if (area < 0) corners.reverse();
    if (!radius) return "M" + corners.map(point => point.map(n).join(" ")).join("L") + "Z";
    const normals = corners.map(([ax, ay], i) => {
      const [bx, by] = corners[(i + 1) % corners.length], length = Math.hypot(bx - ax, by - ay) || 1;
      return [(by - ay) / length, (ax - bx) / length];
    });
    const offset = (point, normal) => [n(point[0] + radius * normal[0]), n(point[1] + radius * normal[1])].join(" ");
    return corners.map((point, i) => {
      const start = offset(point, normals[(i + 3) % 4]);
      const end = offset(point, normals[i]);
      return `${i ? "L" : "M"}${start}A${n(radius)} ${n(radius)} 0 0 1 ${end}`;
    }).join("") + "Z";
  }

  function paths(operations, plot) {
    let batch = new Map(), polarity = true;
    const output = [];
    const flush = () => {
      for (const [width, commands] of batch) output.push([polarity, width, commands.join("")]);
      batch = new Map();
    };
    function draw(segment) {
      const { curve, to } = segment;
      if (!curve) return "L" + plot(to).join(" ");
      const prefix = `A${n(curve.radius)} ${n(curve.radius)} 0`;
      const tail = `${curve.clock ? 1 : 0} `;
      if (samePoint(segment.from, to)) return `${prefix} 0 ${tail}${plot(onArc(curve, .5)).join(" ")}${prefix} 0 ${tail}${plot(to).join(" ")}`;
      return `${prefix} ${curve.span > Math.PI ? 1 : 0} ${tail}${plot(to).join(" ")}`;
    }
    for (const op of operations) {
      if (op.dark !== polarity) { flush(); polarity = op.dark; }
      let width, path;
      if (op.kind === "stroke") {
        width = op.width;
        path = "M" + plot(op.segment.from).join(" ") + draw(op.segment);
      } else if (op.kind === "flash") {
        width = -1;
        path = flash(op, plot);
      } else {
        width = 0;
        path = op.segments.map((segment, i) => segment.move
          ? (i ? "Z" : "") + "M" + plot(segment.move).join(" ") : draw(segment)).join("") + "Z";
      }
      if (!batch.has(width)) batch.set(width, []);
      batch.get(width).push(path);
    }
    flush();
    return output;
  }

  function drills(text, plot) {
    const imperial = /\b(INCH|M72)\b/.test(text);
    const scale = imperial ? 25.4 : 1;
    const format = text.match(/FILE_FORMAT\s*=\s*(\d):(\d)/i) ??
      text.match(/(?:METRIC|INCH)[^\r\n,]*,(?:[LT]Z,)?(0+)\.(0+)/i)?.map((v, i) => i ? String(v.length) : v);
    const trailing = /(?:METRIC|INCH),TZ/.test(text) && !!format;
    const tools = new Map();
    const output = [];
    let current, last = [0, 0];
    const readPoint = str => {
      const words = Object.fromEntries([...str.matchAll(/([XY])([+-]?(?:\d+\.?\d*|\.\d+))/g)].map(m => [m[1], m[2]]));
      if (!Object.keys(words).length) throw new Error("A drill location is missing coordinates.");
      return ["X", "Y"].map((axis, i) => {
        const value = words[axis];
        if (value === undefined) return last[i];
        if (value.includes(".")) return Number(value) * scale;
        if (!format) throw new Error("Use decimal X/Y coordinates for Excellon drill exports.");
        return coordinate(value, +format[1], +format[2], trailing) * scale;
      });
    };
    for (const line of text.split(/\r?\n/)) {
      const command = line.trim();
      const tool = command.match(/^T(\d+)(?:C([\d.]+))?/);
      if (tool) {
        current = tool[1];
        if (tool[2]) tools.set(current, Number(tool[2]) * scale);
        continue;
      }
      if (/^(?:G00|G01|G02|G03|M15|M16|R\d)/.test(command)) throw new Error("Use drilled holes or G85 slots in the Excellon export.");
      if (!/^[XY]|^G85/.test(command)) continue;
      if (!tools.has(current)) throw new Error("A drill location references an undefined tool.");
      const [from, to] = command.split("G85");
      const point = from ? readPoint(from) : last;
      const start = plot(point);
      last = point;
      if (to !== undefined) {
        last = readPoint(to);
        output.push([...start, tools.get(current), ...plot(last)]);
      } else {
        output.push([...start, tools.get(current)]);
      }
    }
    return output;
  }

  async function read(selected) {
    const files = [...selected];
    if (!files.length || files.length > 100 || files.reduce((sum, file) => sum + file.size, 0) > maxBytes) {
      throw new Error("Choose up to 100 files with a combined size of 64 MB or less.");
    }
    const sets = files.filter(file => /\.zip$/i.test(file.name));
    if (sets.length && files.length !== 1) throw new Error("Choose one ZIP or a set of individual Gerber files.");
    const entries = sets.length ? await zipFiles(sets[0]) : await Promise.all(
      files.filter(file => exportName.test(file.name)).map(async file => ({ name: file.name, text: await file.text() })),
    );
    const groups = Map.groupBy(entries.filter(entry => layerFor(entry)), layerFor);
    const outlineFiles = groups.get("outline");
    if (outlineFiles?.length !== 1) throw new Error("Include one board outline Gerber, such as Edge_Cuts.gbr.");
    const world = contours(gerber(outlineFiles[0].text, true));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const loop of world) for (const [x, y] of loop) {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    const w = n(maxX - minX), h = n(maxY - minY);
    if (Math.min(w, h) < .1 || Math.max(w, h) > 3000) throw new Error("The board dimensions are outside the supported range.");
    const plot = ([x, y]) => [n(x - minX), n(maxY - y)];
    const layers = {};
    let copperLayers = 0;
    for (const [key, group] of groups) {
      if (key === "job" || key === "outline" || key === "drill" || key === "gerber-drill") continue;
      const drawing = group.flatMap(file => {
        try { return paths(gerber(file.text), plot); }
        catch (error) { throw new Error(file.name + " — " + error.message); }
      });
      if (drawing.length) {
        layers[key] = drawing;
        if (key.endsWith("-copper")) copperLayers += group.length;
      }
    }
    if (!Object.keys(layers).length) throw new Error("Include at least one copper, mask, paste, or silkscreen layer.");
    const holes = (groups.get("drill") ?? []).flatMap(file => {
      try { return drills(file.text, plot); }
      catch (error) { throw new Error(file.name + " — " + error.message); }
    });
    const gerberDrills = (groups.get("gerber-drill") ?? []).flatMap(file => gerber(file.text));
    if (gerberDrills.some(op => op.kind !== "flash" || !op.dark)) {
      throw new Error("This viewer supports flashed holes in Gerber drill layers.");
    }
    const drillPath = gerberDrills.map(op => flash(op, plot)).join("");
    let job = {};
    try { job = JSON.parse(groups.get("job")?.[0]?.text ?? "{}").GeneralSpecs ?? {}; } catch {}
    const thickness = Number(job.BoardThickness);
    const name = files.length === 1 && sets.length
      ? files[0].name.replace(/\.zip$/i, "")
      : outlineFiles[0].name.replace(/(?:[-_ .]*Edge[_ -]?Cuts)?\.[^.]+$/i, "");
    return { title: name || "Imported board", w, h, thickness: thickness > 0 && thickness < 25 ? thickness : 1.6,
      copperLayers: Number(job.LayerNumber) || copperLayers, layers, holes, drillPath,
      holeCount: holes.length + gerberDrills.length, outlines: world.map(loop => loop.map(plot)) };
  }

  return { read };
})();
