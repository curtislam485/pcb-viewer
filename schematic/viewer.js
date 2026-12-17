import { AnnotationType, GlobalWorkerOptions, getDocument } from "./vendor/pdfjs/build/pdf.min.mjs";

const vendor = new URL("./vendor/pdfjs/", document.baseURI);
const embeddedFiles = document.getElementById("pdf-resources");
const resources = embeddedFiles && JSON.parse(embeddedFiles.textContent);
const decode = data => Uint8Array.from(atob(data), char => char.charCodeAt(0));
GlobalWorkerOptions.workerSrc = resources
  ? URL.createObjectURL(new Blob([decode(resources.worker)], { type: "text/javascript" }))
  : new URL("build/pdf.worker.min.mjs", vendor).href;

class BundledPdfResources {
  async fetch({ kind, filename }) {
    const file = resources[kind]?.[filename];
    if (!file) throw new Error("PDF resource unavailable.");
    return decode(file);
  }
}

const pdfOptions = resources ? {
  BinaryDataFactory: BundledPdfResources,
  useWorkerFetch: false,
  cMapPacked: true,
} : {
  cMapUrl: new URL("cmaps/", vendor).href,
  cMapPacked: true,
  iccUrl: new URL("iccs/", vendor).href,
  standardFontDataUrl: new URL("standard_fonts/", vendor).href,
  wasmUrl: new URL("wasm/", vendor).href,
};

const byId = id => document.getElementById(id);
const stage = byId("stage");
const paper = byId("paper");
const list = byId("sheet-list");
const workbench = document.querySelector(".workbench");
const documentStatus = byId("document-status");
const closeButton = byId("close");
const status = byId("status");
const file = byId("file");
const back = byId("back");
const previous = byId("previous");
const next = byId("next");
const fit = byId("fit");
const zoomIn = byId("zoom-in");
const zoomOut = byId("zoom-out");
const minZoom = 0.7;
const maxZoom = 5;

let pdf, loading, rendering;
let documentVersion = 0;
let renderVersion = 0;
let scheduled;
let pageNumber = 1;
let zoom = 1;
let sheets = [];
let history = [];
let drag;
const pageCache = new Map();

function report(message, error = false) {
  const output = workbench.hidden ? documentStatus : status;
  output.textContent = message;
  output.toggleAttribute("data-error", error);
  output.hidden = !message;
}

function updateControls() {
  back.disabled = !pdf || history.length === 0;
  previous.disabled = !pdf || pageNumber === 1;
  next.disabled = !pdf || pageNumber === pdf.numPages;
  fit.disabled = !pdf;
  zoomIn.disabled = !pdf || zoom >= maxZoom;
  zoomOut.disabled = !pdf || zoom <= minZoom;
  byId("page-number").textContent = pdf ? `${pageNumber} / ${pdf.numPages}` : "–";
  for (const [index, item] of [...list.children].entries()) {
    const button = item.firstElementChild;
    if (index + 1 === pageNumber) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

async function resolveDestination(document, destination) {
  const target = typeof destination === "string" ? await document.getDestination(destination) : destination;
  if (!Array.isArray(target) || target.length === 0) return null;
  const ref = target[0];
  const index = Number.isInteger(ref) ? ref : ref && await document.getPageIndex(ref);
  return Number.isInteger(index) && index >= 0 && index < document.numPages ? index + 1 : null;
}

async function readSheets(document) {
  const [labels, outline] = await Promise.all([
    document.getPageLabels().catch(() => null),
    document.getOutline().catch(() => null),
  ]);
  const bookmarks = [];
  const sheetPattern = /([^/\\]+)\.SchDoc(?:\(.*\))?$/i;
  function collect(items, parent) {
    for (const item of items) {
      const title = item.title.trim();
      const sheet = title.match(sheetPattern);
      const entry = { title, dest: item.dest, parent, sheetName: sheet?.[1].replaceAll("_", " ") };
      if (entry.dest && title) bookmarks.push(entry);
      collect(item.items ?? [], entry.sheetName && entry.dest ? entry : parent);
    }
  }
  collect(outline ?? []);
  // Altium puts a print job above the sheet bookmarks and component entries below them.
  const sheetBookmarks = bookmarks.filter(item => item.sheetName);
  const candidates = sheetBookmarks.length ? sheetBookmarks : bookmarks;
  await Promise.all(candidates.map(async item => {
    item.page = await resolveDestination(document, item.dest).catch(() => null);
  }));
  const pages = Array.from({ length: document.numPages }, (_, index) => ({
    label: labels?.[index] ?? String(index + 1),
    parents: new Set(),
  }));
  for (const item of candidates) {
    if (!item.page) continue;
    const page = pages[item.page - 1];
    page.title ??= item.sheetName || item.title;
    const parent = item.parent?.page;
    if (parent && parent !== item.page) page.parents.add(parent);
  }
  for (const page of pages) page.title ??= `Sheet ${page.label}`;
  return pages;
}

function renderSheetList() {
  const items = sheets.map(({ label, title }, index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const number = document.createElement("span");
    number.className = "sheet-id";
    number.textContent = label;
    number.setAttribute("aria-hidden", "true");
    button.type = "button";
    button.append(number, title);
    button.addEventListener("click", () => showSheet(index + 1));
    item.append(button);
    return item;
  });
  list.replaceChildren(...items);
}

function clearDocument() {
  documentVersion++;
  renderVersion++;
  clearTimeout(scheduled);
  rendering?.cancel();
  rendering = undefined;
  void loading?.destroy().catch(() => {});
  loading = undefined;
  pdf = undefined;
  pageNumber = 1;
  zoom = 1;
  history = [];
  sheets = [];
  pageCache.clear();
  paper.replaceChildren();
  paper.hidden = true;
  list.replaceChildren();
  byId("document-title").textContent = "";
  workbench.hidden = true;
  closeButton.hidden = true;
  report("");
  updateControls();
}

async function openDocument(title, loadBytes) {
  clearDocument();
  const version = documentVersion;
  closeButton.hidden = false;
  report("Opening PDF…");

  try {
    const data = await loadBytes();
    if (version !== documentVersion) return;
    loading = getDocument({ data, ...pdfOptions });
    const opened = await loading.promise;
    const pages = await readSheets(opened);
    if (version !== documentVersion) return;
    pdf = opened;
    sheets = pages;
    byId("document-title").textContent = title;
    documentStatus.hidden = true;
    workbench.hidden = false;
    renderSheetList();
    showSheet(1, { remember: false });
    return true;
  } catch (error) {
    if (version !== documentVersion) return;
    clearDocument();
    report(`Could not open the PDF. ${error.message}`, true);
    return false;
  }
}

function loadHostedPdf(source, title) {
  return openDocument(title, async () => {
    const url = new URL(source, location.href);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== location.origin) {
      throw new Error("Serve the viewer and PDF from the same website.");
    }
    const response = await fetch(url, { redirect: "error" });
    if (!response.ok) throw new Error(`File unavailable (HTTP ${response.status}).`);
    return new Uint8Array(await response.arrayBuffer());
  });
}

function clearSourceUrl() {
  const url = new URL(location.href);
  if (!url.searchParams.has("pdf")) return;
  url.searchParams.delete("pdf");
  url.searchParams.delete("title");
  window.history.replaceState(null, "", url);
}

function showSheet(number, { remember = true } = {}) {
  if (!pdf || !Number.isInteger(number) || number < 1 || number > pdf.numPages) return;
  if (number !== pageNumber && remember) history.push(pageNumber);
  pageNumber = number;
  zoom = 1;
  paper.hidden = true;
  updateControls();
  report(`Opening ${sheets[number - 1].title}…`);
  requestRender();
}

async function readPorts(page) {
  // Altium exports invisible PO identifiers over the visible port labels.
  // Check both the name and position so ordinary net labels stay inert.
  const { items } = await page.getTextContent();
  const labels = new Map();
  for (const item of items) {
    const name = item.str?.trim();
    if (!name) continue;
    const id = "PO" + name.replace(/[^a-z0-9]/gi, "0");
    if (!labels.has(id)) labels.set(id, []);
    labels.get(id).push(item);
  }

  const ports = new Map();
  for (const tag of items) {
    const matches = labels.get(tag.str?.trim());
    if (!matches || !tag.width || !tag.height) continue;
    const [x, y] = tag.transform.slice(4);
    const label = matches.find(item => {
      const centerX = item.transform[4] + item.width / 2;
      return centerX >= x && centerX <= x + tag.width &&
        Math.abs(item.transform[5] - y) < tag.height / 2;
    });
    if (!label) continue;
    // Repeated tags and individual bus members can share one symbol.
    const bottom = y - tag.height * 0.3;
    const rect = [x, bottom, x + tag.width, bottom + tag.height];
    ports.set(`${x},${y}`, { rect, port: label.str.trim() });
  }
  return [...ports.values()];
}

function readPage(document, number, hasParent) {
  if (!pageCache.has(number)) {
    pageCache.set(number, (async () => {
      const page = await document.getPage(number);
      const [annotations, ports] = await Promise.all([
        page.getAnnotations({ intent: "display" }),
        hasParent ? readPorts(page).catch(() => []) : [],
      ]);
      const linkAnnotations = annotations.filter(annotation => annotation.annotationType === AnnotationType.LINK);
      const links = await Promise.all(linkAnnotations.map(async annotation => {
        const namedActions = { FirstPage: 1, LastPage: document.numPages, NextPage: number + 1, PrevPage: number - 1 };
        const target = annotation.dest
          ? await resolveDestination(document, annotation.dest).catch(() => null)
          : Object.hasOwn(namedActions, annotation.action) ? namedActions[annotation.action] : null;
        return { target, rect: annotation.rect };
      }));
      return { page, ports, links: links.filter(({ target, rect }) =>
        target >= 1 && target <= document.numPages && rect?.length === 4 && rect.every(Number.isFinite)) };
    })());
  }
  return pageCache.get(number);
}

function makeLink({ rect, target, port }, viewport) {
  const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
  const button = document.createElement("button");
  button.className = port ? "sheet-link port-link" : "sheet-link";
  button.type = "button";
  const title = sheets[target - 1].title;
  button.title = port ? `${port} · Return to ${title}` : `Go to ${title}`;
  button.setAttribute("aria-label", button.title);
  Object.assign(button.style, {
    left: `${100 * Math.min(x1, x2) / viewport.width}%`,
    top: `${100 * Math.min(y1, y2) / viewport.height}%`,
    width: `${100 * Math.abs(x1 - x2) / viewport.width}%`,
    height: `${100 * Math.abs(y1 - y2) / viewport.height}%`,
  });
  button.addEventListener("click", () => {
    stage.focus({ preventScroll: true });
    showSheet(target);
  });
  return button;
}

function requestRender(zooming = false) {
  const version = ++renderVersion;
  rendering?.cancel();
  clearTimeout(scheduled);
  scheduled = setTimeout(() => drawSheet(version, zooming), zooming ? 85 : 0);
}

async function drawSheet(version, zooming) {
  if (!pdf || version !== renderVersion) return;
  const number = pageNumber;
  try {
    const { parents } = sheets[number - 1];
    // A shared sheet can appear under several parents. Prefer the one visited most recently.
    const parent = parents.size === 1 ? [...parents][0] : history.findLast(value => parents.has(value));
    const { page, links, ports } = await readPage(pdf, number, parents.size > 0);
    if (version !== renderVersion) return;
    const original = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(1, stage.offsetWidth - 26);
    const availableHeight = Math.max(1, stage.offsetHeight - 26);
    const scale = zoom * Math.min(availableWidth / original.width, availableHeight / original.height);
    const viewport = page.getViewport({ scale });
    // Supersample fine text and traces even on 1x displays. Bound memory at high zoom.
    const ratio = Math.min(Math.max(2, window.devicePixelRatio || 1), 3,
      Math.sqrt(16000000 / (viewport.width * viewport.height)), 8192 / Math.max(viewport.width, viewport.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width * ratio));
    canvas.height = Math.max(1, Math.round(viewport.height * ratio));
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", sheets[number - 1].title);
    const transform = [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0];
    rendering = page.render({ canvas, viewport, transform });
    await rendering.promise;
    if (version !== renderVersion) return;
    rendering = undefined;
    paper.style.width = `${viewport.width}px`;
    paper.style.height = `${viewport.height}px`;
    const portLinks = parent ? ports.map(port => makeLink({ ...port, target: parent }, viewport)) : [];
    paper.replaceChildren(canvas, ...portLinks, ...links.map(link => makeLink(link, viewport)));
    paper.hidden = false;
    if (!zooming) {
      stage.scrollTo((stage.scrollWidth - stage.clientWidth) / 2, (stage.scrollHeight - stage.clientHeight) / 2);
    }
    const linkCount = links.length === 1 ? "1 sheet link" : `${links.length} sheet links`;
    const navigation = [];
    if (links.length || !portLinks.length) navigation.push(linkCount);
    if (portLinks.length) navigation.push(`Click a port to return to ${sheets[parent - 1].title}`);
    report(`${Math.round(zoom * 100)}% of fit · ${navigation.join(" · ")}`);
  } catch (error) {
    if (version !== renderVersion || error.name === "RenderingCancelledException") return;
    paper.hidden = true;
    report(`Could not draw this sheet. ${error.message}`, true);
  }
}

function setZoom(value, pointer) {
  if (!pdf || paper.hidden) return;
  const nextZoom = Math.min(maxZoom, Math.max(minZoom, value));
  if (nextZoom === zoom) return;
  const bounds = stage.getBoundingClientRect();
  const x = pointer?.clientX ?? bounds.left + stage.clientWidth / 2;
  const y = pointer?.clientY ?? bounds.top + stage.clientHeight / 2;
  const before = paper.getBoundingClientRect();
  const factor = nextZoom / zoom;
  zoom = nextZoom;
  updateControls();
  // Scale the existing sheet and its hit areas immediately, then redraw the PDF at full detail.
  paper.style.width = `${before.width * factor}px`;
  paper.style.height = `${before.height * factor}px`;
  const after = paper.getBoundingClientRect();
  stage.scrollBy(after.left + (x - before.left) * factor - x, after.top + (y - before.top) * factor - y);
  requestRender(true);
}

stage.addEventListener("wheel", event => {
  if (!pdf || !event.deltaY) return;
  event.preventDefault();
  let pixels = event.deltaY;
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) pixels *= 32;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) pixels *= stage.clientHeight;
  const steps = Math.max(-3, Math.min(3, pixels / 100));
  setZoom(zoom * 1.12 ** -steps, event);
}, { passive: false });

stage.addEventListener("pointerdown", event => {
  if (event.button !== 0 || event.pointerType !== "mouse" || event.target.closest("button")) return;
  drag = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
  stage.setPointerCapture(event.pointerId);
  stage.setAttribute("data-panning", "");
});
stage.addEventListener("pointermove", event => {
  if (drag) stage.scrollTo(drag.left + drag.x - event.clientX, drag.top + drag.y - event.clientY);
});
stage.addEventListener("lostpointercapture", () => {
  drag = undefined;
  stage.removeAttribute("data-panning");
});

back.addEventListener("click", () => showSheet(history.pop(), { remember: false }));
previous.addEventListener("click", () => showSheet(pageNumber - 1));
next.addEventListener("click", () => showSheet(pageNumber + 1));
fit.addEventListener("click", () => setZoom(1));
zoomIn.addEventListener("click", () => setZoom(zoom * 1.25));
zoomOut.addEventListener("click", () => setZoom(zoom / 1.25));
byId("open").addEventListener("click", () => file.click());
closeButton.addEventListener("click", () => {
  clearDocument();
  clearSourceUrl();
  byId("open").focus();
});
file.addEventListener("change", () => {
  const [selected] = file.files;
  file.value = "";
  if (!selected) return;
  clearSourceUrl();
  openDocument(selected.name, async () => new Uint8Array(await selected.arrayBuffer()));
});
new ResizeObserver(() => {
  if (pdf) requestRender();
}).observe(stage, { box: "border-box" });

if (document.documentElement.hasAttribute("data-embed")) {
  window.openSchematic = file => openDocument("Sheets", async () => new Uint8Array(await file.arrayBuffer()));
} else {
  const params = new URLSearchParams(location.search);
  const source = params.get("pdf")?.trim();
  if (source) loadHostedPdf(source, params.get("title") || "Schematic sheets");
}
