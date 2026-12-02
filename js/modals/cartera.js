import { calcStats, entradasEUR, statsTotalCalc } from "../calc.js";
import { bloqueado, saveState, state } from "../state.js";
import { $, $$, esc, fmt, fmtE, iniciales } from "../utils.js";
import { render } from "../views/render.js";
import { openProdModal } from "./producto.js";

// ═══════════════════════════════════════════════════════════════════════════
// SELECTOR DE CARTERA · hoja con el Total y los productos
// ═══════════════════════════════════════════════════════════════════════════
// Sustituye a la barra de pestañas: el título de la cabecera ("Total ⌄",
// "Bitcoin ⌄") abre esta hoja. Cada fila lleva valor y rentabilidad, como
// Posiciones del Total; mantener pulsado (o arrastrar en escritorio) un producto
// lo cambia de orden. Sin gráficos ni otras visualizaciones (CLAUDE.md).

const COLOR_TOTAL = "#FBBF24";
const ICONO_TOTAL = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4a8 8 0 1 0 8 8h-8z"/><path d="M14.5 2.5a8 8 0 0 1 7 7h-7z"/></svg>`;
const CHECK = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const TACTIL = typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

let _trasArrastre = false;   // suprime el click sintético que sigue a soltar

export function abrirSelectorCartera() {
  pintarLista();
  $("#modalCartera").classList.add("open");
}

function cerrar() { $("#modalCartera").classList.remove("open"); }

function elegir(id) {
  cerrar();
  if (state.tab === id) return;
  state.tab = id;
  render();
  window.scrollTo(0, 0);
}

const rentHTML = (rent) => rent == null ? ""
  : `<span class="pos-sub pos-rent" style="color:${rent >= 0 ? "var(--green)" : "var(--red)"}">${rent >= 0 ? "▲" : "▼"} ${fmt(Math.abs(rent))} %</span>`;

function filaHTML({ id, avatar, color, nombre, sub, valor, rent, arrastrable }) {
  const actual = state.tab === id;
  return `
    <button class="posicion sel-fila" data-sel="${esc(id)}" ${arrastrable ? 'draggable="true"' : ""} ${actual ? 'aria-current="true"' : ""}>
      <span class="avatar" style="background:${color}26;color:${color}">${avatar}</span>
      <span class="pos-cuerpo"><span class="pos-nombre">${esc(nombre)}</span><span class="pos-sub">${sub}</span></span>
      <span class="pos-cifras">${valor != null ? `<span class="pos-valor">${fmtE(valor)}</span>` : `<span class="pos-sub">Sin entradas</span>`}${rentHTML(rent)}</span>
      <span class="sel-check" aria-hidden="true">${actual ? CHECK : ""}</span>
    </button>`;
}

function pintarLista() {
  // En euros, como Posiciones del Total
  const pos = state.productos.map(p => {
    const u = calcStats(entradasEUR(state, p)).at(-1);
    return { p, valor: u ? u.valor : null, rent: u ? u.rentPct : null };
  });
  const totalValor = pos.reduce((s, x) => s + (x.valor || 0), 0);
  const tot = statsTotalCalc(state).at(-1);
  const n = state.productos.length;

  let html = filaHTML({
    id: "total", avatar: ICONO_TOTAL, color: COLOR_TOTAL, nombre: "Total",
    sub: `${n} ${n === 1 ? "producto" : "productos"}`,
    valor: tot ? tot.valor : null, rent: tot ? tot.rentPct : null,
  });
  html += pos.map(({ p, valor, rent }) => filaHTML({
    id: p.id, avatar: esc(iniciales(p.nombre)), color: p.color, nombre: p.nombre,
    sub: [totalValor > 0 && valor != null ? `${fmt(valor / totalValor * 100, 1)} %` : null, p.tipologia ? esc(p.tipologia) : null]
      .filter(Boolean).join(" · ") || "&nbsp;",
    valor, rent, arrastrable: n > 1,
  })).join("");
  html += `
    <button class="posicion sel-fila sel-nuevo" id="selNuevoProd">
      <span class="avatar sel-nuevo-ico" aria-hidden="true">+</span>
      <span class="pos-cuerpo"><span class="pos-nombre">Nuevo producto</span></span>
    </button>`;

  $("#selLista").innerHTML = html;
  $("#selNota").textContent = n > 1
    ? (TACTIL ? "Mantén pulsado un producto y arrástralo para cambiar el orden." : "Arrastra un producto para cambiar el orden.")
    : "";

  $$("#selLista [data-sel]").forEach(b => b.onclick = () => {
    if (_trasArrastre) { _trasArrastre = false; return; }
    elegir(b.dataset.sel);
  });
  $("#selNuevoProd").onclick = () => { cerrar(); openProdModal(); };
  bindReorden();
}

function reordenar(srcId, dstId) {
  if (bloqueado()) return;
  const si = state.productos.findIndex(p => p.id === srcId);
  const di = state.productos.findIndex(p => p.id === dstId);
  if (si === -1 || di === -1 || si === di) return;
  const arr = [...state.productos];
  arr.splice(di, 0, arr.splice(si, 1)[0]);
  state.productos = arr;
  saveState();
  render();
  pintarLista();   // la hoja sigue abierta con el orden nuevo
}

// Arrastrar en escritorio (HTML5) y mantener pulsado + arrastrar en el móvil:
// un toque corto elige y un deslizamiento corto hace scroll en la hoja.
function bindReorden() {
  const filas = $$("#selLista .sel-fila[draggable='true']");
  const limpiar = () => $$("#selLista .sel-fila").forEach(f => f.classList.remove("drag-over", "dragging"));
  let dragId = null;

  filas.forEach(fila => {
    fila.addEventListener("dragstart", e => {
      dragId = fila.dataset.sel;
      fila.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
    });
    fila.addEventListener("dragend", () => { dragId = null; limpiar(); });
    fila.addEventListener("dragover", e => {
      if (!dragId || fila.dataset.sel === dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      $$("#selLista .sel-fila").forEach(f => f.classList.remove("drag-over"));
      fila.classList.add("drag-over");
    });
    fila.addEventListener("dragleave", () => fila.classList.remove("drag-over"));
    fila.addEventListener("drop", e => {
      e.preventDefault();
      if (dragId && dragId !== fila.dataset.sel) reordenar(dragId, fila.dataset.sel);
    });

    let origen = null, x0 = 0, y0 = 0, pulsacion = null, arrastrando = false;
    const cancelar = () => {
      clearTimeout(pulsacion); pulsacion = null;
      origen = null; arrastrando = false;
      limpiar();
    };
    const destino = (t) => document.elementFromPoint(t.clientX, t.clientY)?.closest?.("#selLista .sel-fila[draggable='true']");
    fila.addEventListener("contextmenu", e => { if (origen) e.preventDefault(); });
    fila.addEventListener("touchstart", e => {
      origen = fila.dataset.sel; arrastrando = false;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
      pulsacion = setTimeout(() => {
        arrastrando = true;
        fila.classList.add("dragging");
        if (navigator.vibrate) navigator.vibrate(15);
      }, 400);
    }, { passive: true });
    fila.addEventListener("touchmove", e => {
      if (!origen) return;
      const t = e.touches[0];
      if (!arrastrando) {
        if (Math.abs(t.clientX - x0) > 8 || Math.abs(t.clientY - y0) > 8) cancelar();   // era un scroll
        return;
      }
      e.preventDefault();   // mientras se arrastra, la hoja no hace scroll
      const d = destino(t);
      $$("#selLista .sel-fila").forEach(f => f.classList.remove("drag-over"));
      if (d && d.dataset.sel !== origen) d.classList.add("drag-over");
    }, { passive: false });
    fila.addEventListener("touchend", e => {
      clearTimeout(pulsacion); pulsacion = null;
      if (origen && arrastrando) {
        const d = destino(e.changedTouches[0]);
        // Suprime solo el click sintético inmediato (la lista se vuelve a pintar)
        _trasArrastre = true;
        setTimeout(() => { _trasArrastre = false; }, 400);
        const src = origen;
        cancelar();
        if (d && d.dataset.sel !== src) reordenar(src, d.dataset.sel);
        return;
      }
      cancelar();
    });
    fila.addEventListener("touchcancel", cancelar);
  });
}
