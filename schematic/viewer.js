import { AnnotationType, GlobalWorkerOptions, getDocument } from "./vendor/pdfjs/build/pdf.min.mjs";

const vendor = new URL("./vendor/pdfjs/", import.meta.url);
GlobalWorkerOptions.workerSrc = new URL("build/pdf.worker.min.mjs", vendor).href;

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

async function readSheetNames(document) {
  const [labels, outline] = await Promise.all([
    document.getPageLabels().catch(() => null),
    document.getOutline().catch(() => null),
  ]);
  const bookmarks = [];
  function collect(items) {
    for (const item of items) {
      if (item.dest && item.title.trim()) bookmarks.push(item);
      collect(item.items ?? []);
    }
  }
  collect(outline ?? []);
  // Altium puts a print job above the sheet bookmarks and component entries below them.
  const sheetBookmarks = bookmarks.filter(item => /\.SchDoc(?:\(|$)/i.test(item.title));
  const candidates = sheetBookmarks.length ? sheetBookmarks : bookmarks;
  const destinations = await Promise.all(candidates.map(item => resolveDestination(document, item.dest).catch(() => null)));
  const titles = new Map();
  destinations.forEach((number, index) => {
    if (!number || titles.has(number)) return;
    const title = candidates[index].title.trim();
    const sheet = title.match(/([^/\\]+)\.SchDoc(?:\(.*\))?$/i);
    titles.set(number, sheet ? sheet[1].replaceAll("_", " ") : title);
  });
  return Array.from({ length: document.numPages }, (_, index) => ({
    label: labels?.[index] ?? String(index + 1),
    title: titles.get(index + 1) ?? `Sheet ${labels?.[index] ?? index + 1}`,
  }));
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
  cancelAnimationFrame(scheduled);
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
    loading = getDocument({
      data,
      cMapUrl: new URL("cmaps/", vendor).href,
      cMapPacked: true,
      iccUrl: new URL("iccs/", vendor).href,
      standardFontDataUrl: new URL("standard_fonts/", vendor).href,
      wasmUrl: new URL("wasm/", vendor).href,
    });
    const opened = await loading.promise;
    const names = await readSheetNames(opened);
    if (version !== documentVersion) return;
    pdf = opened;
    sheets = names;
    byId("document-title").textContent = title;
    documentStatus.hidden = true;
    workbench.hidden = false;
    renderSheetList();
    showSheet(1, { remember: false });
  } catch (error) {
    if (version !== documentVersion) return;
    clearDocument();
    report(`Could not open the PDF. ${error.message}`, true);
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
  updateControls();
  report(`Opening ${sheets[number - 1].title}…`);
  requestRender();
}

function readPage(document, number) {
  if (!pageCache.has(number)) {
    pageCache.set(number, (async () => {
      const page = await document.getPage(number);
      const annotations = await page.getAnnotations({ intent: "display" });
      const linkAnnotations = annotations.filter(annotation => annotation.annotationType === AnnotationType.LINK);
      const links = await Promise.all(linkAnnotations.map(async annotation => {
        const namedActions = { FirstPage: 1, LastPage: document.numPages, NextPage: number + 1, PrevPage: number - 1 };
        const target = annotation.dest
          ? await resolveDestination(document, annotation.dest).catch(() => null)
          : Object.hasOwn(namedActions, annotation.action) ? namedActions[annotation.action] : null;
        return { target, rect: annotation.rect };
      }));
      return { page, links: links.filter(({ target, rect }) =>
        target >= 1 && target <= document.numPages && rect?.length === 4 && rect.every(Number.isFinite)) };
    })());
  }
  return pageCache.get(number);
}

function makeLink({ rect, target }, viewport) {
  const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
  const button = document.createElement("button");
  button.className = "sheet-link";
  button.type = "button";
  button.title = `Go to ${sheets[target - 1].title}`;
  button.setAttribute("aria-label", button.title);
  Object.assign(button.style, {
    left: `${Math.min(x1, x2)}px`,
    top: `${Math.min(y1, y2)}px`,
    width: `${Math.abs(x1 - x2)}px`,
    height: `${Math.abs(y1 - y2)}px`,
  });
  button.addEventListener("click", () => {
    stage.focus({ preventScroll: true });
    showSheet(target);
  });
  return button;
}

function requestRender(center) {
  const version = ++renderVersion;
  rendering?.cancel();
  cancelAnimationFrame(scheduled);
  scheduled = requestAnimationFrame(() => drawSheet(version, center));
}

async function drawSheet(version, center) {
  if (!pdf || version !== renderVersion) return;
  const number = pageNumber;
  try {
    const { page, links } = await readPage(pdf, number);
    if (version !== renderVersion) return;
    const original = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(1, stage.clientWidth - 26);
    const availableHeight = Math.max(1, stage.clientHeight - 26);
    const scale = zoom * Math.min(availableWidth / original.width, availableHeight / original.height);
    const viewport = page.getViewport({ scale });
    const ratio = Math.min(devicePixelRatio || 1, 2.5, Math.sqrt(12000000 / (viewport.width * viewport.height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
    canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", sheets[number - 1].title);
    rendering = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
    await rendering.promise;
    if (version !== renderVersion) return;
    rendering = undefined;
    paper.style.width = `${viewport.width}px`;
    paper.style.height = `${viewport.height}px`;
    paper.replaceChildren(canvas, ...links.map(link => makeLink(link, viewport)));
    paper.hidden = false;
    stage.scrollTo(
      (center?.x ?? 0.5) * stage.scrollWidth - stage.clientWidth / 2,
      (center?.y ?? 0.5) * stage.scrollHeight - stage.clientHeight / 2,
    );
    const linkCount = links.length === 1 ? "1 sheet link" : `${links.length} sheet links`;
    report(`${Math.round(zoom * 100)}% of fit · ${linkCount}`);
  } catch (error) {
    if (version !== renderVersion || error.name === "RenderingCancelledException") return;
    paper.hidden = true;
    report(`Could not draw this sheet. ${error.message}`, true);
  }
}

function setZoom(value) {
  if (!pdf) return;
  zoom = Math.min(maxZoom, Math.max(minZoom, value));
  updateControls();
  const center = {
    x: (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth,
    y: (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight,
  };
  requestRender(center);
}

stage.addEventListener("wheel", event => {
  if (!event.ctrlKey || !pdf) return;
  event.preventDefault();
  setZoom(zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12));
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
}).observe(stage);

const params = new URLSearchParams(location.search);
const source = params.get("pdf")?.trim();
if (source) loadHostedPdf(source, params.get("title") || "Schematic sheets");
