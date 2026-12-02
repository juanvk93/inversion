import { calcPendientes, invalidateStatsCache } from "../calc.js";
import { destroyAllCharts } from "../charts.js";
import { cargarTiposCambio } from "../divisas.js";
import { checkLogros } from "../logros.js";
import { nuevaEntrada } from "../modals/entrada.js";
import { refreshAllPricesAsync } from "../precios.js";
import { state } from "../state.js";
import { $, $$, RESERVED_IDS, hoy, oscurecerHasta } from "../utils.js";
import { renderAsignacion } from "./asignacion.js";
import { renderBenchmark } from "./benchmark.js";
import { ACCENT_CIERRE, renderCierre } from "./cierre.js";
import { renderConfig } from "./config.js";
import { renderDiff } from "./diff.js";
import { renderFIRE } from "./fire.js";
import { renderFiscal } from "./fiscal.js";
import { renderTabActual } from "./producto.js";
import { renderProyeccion } from "./proyeccion.js";
import { renderResumen } from "./resumen.js";

// ═══════════════════════════════════════════════════════════════════════════
// 7. RENDER
// ═══════════════════════════════════════════════════════════════════════════

// Color de acento de la vista activa. En el tema claro, oscurecido para que se
// lea sobre blanco (texto, líneas y botones con texto blanco).
export const acento = (color) => document.documentElement.classList.contains("light") ? oscurecerHasta(color) : color;

export function getAccentColor() {
  return acento(acentoBase());
}

function acentoBase() {
  if (state.tab === "proyeccion") return "#A78BFA";
  if (state.tab === "fire")       return "#34D399";
  if (state.tab === "asignacion") return "#22D3EE";
  if (state.tab === "diff")       return "#FB923C";
  if (state.tab === "fiscal")     return "#F87171";
  if (state.tab === "benchmark")  return "#38BDF8";
  if (state.tab === "config")     return "#94A3B8";
  if (state.tab === "cierre")     return ACCENT_CIERRE;
  if (state.tab === "total")      return "#FBBF24";
  return state.productos.find(p => p.id === state.tab)?.color || "#FBBF24";
}

export function setAccentVars(color) {
  color = acento(color);
  document.documentElement.style.setProperty("--accent",      color);
  document.documentElement.style.setProperty("--accent-soft", color + "0F");
  document.documentElement.style.setProperty("--accent-line", color + "18");
  document.documentElement.style.setProperty("--accent-glow", color + "09");
}

// Cabecera: título con el Total o el producto que se ve ("Bitcoin ⌄"); al tocarlo
// se abre el selector de cartera (js/modals/cartera.js), que sustituye a la barra
// de pestañas. En las vistas de análisis, configuración y cierre no se muestra:
// cada una tiene su propio título. Solo texto (CLAUDE.md).
function renderCabecera(esCartera) {
  const wrap = $("#tabSelWrap");
  if (!wrap) return;
  wrap.hidden = !esCartera;
  if (!esCartera) return;
  const prod = state.productos.find(p => p.id === state.tab);
  $("#tabSelNombre").textContent = prod ? prod.nombre : "Total";
}

// Lista plana de IDs de pestaña (para atajos 1-9)
export function tabIds() {
  return ["total", ...state.productos.map(p => p.id)];
}

// Barra inferior: qué sección está activa y a qué pestaña vuelve "Cartera"
const VISTAS_ANALISIS = new Set(["resumen", "proyeccion", "fire", "asignacion", "diff", "fiscal", "benchmark"]);
function marcarNavegacion(esCartera) {
  if (esCartera) state.ultimaCartera = state.tab;
  const activa = esCartera ? "cartera"
    : state.tab === "cierre" ? "cierre"
    : VISTAS_ANALISIS.has(state.tab) ? "analisis"
    : state.tab === "config" ? "mas" : "";
  $$("#bottomNav [data-nav]").forEach(b => {
    const on = b.dataset.nav === activa;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  // Punto en "Cierre" si hay meses sin registrar (mismo criterio que el aviso del Total)
  $("#btnCierre")?.classList.toggle("pendiente", calcPendientes(state, hoy(), new Date().getDate()).length > 0);
  const add = $("#fabAddEntry");
  if (add) add.onclick = () => nuevaEntrada();
}

export function render() {
  invalidateStatsCache();
  destroyAllCharts();
  const accent = getAccentColor();
  setAccentVars(accent);
  const esCartera = !RESERVED_IDS.has(state.tab) || state.tab === "total";
  renderCabecera(esCartera);
  marcarNavegacion(esCartera);

  let result;
  if      (state.tab === "resumen")    result = renderResumen();
  else if (state.tab === "proyeccion") result = renderProyeccion();
  else if (state.tab === "fire")       result = renderFIRE();
  else if (state.tab === "asignacion") result = renderAsignacion();
  else if (state.tab === "diff")       result = renderDiff();
  else if (state.tab === "fiscal")     result = renderFiscal();
  else if (state.tab === "benchmark")  result = renderBenchmark();
  else if (state.tab === "config")     result = renderConfig();
  else if (state.tab === "cierre")     result = renderCierre();
  else                                  result = renderTabActual();
  // Hitos automáticos: se evalúan tras cada render (barato, stats cacheadas)
  checkLogros();
  // Fetch async de precios CoinGecko + re-render si llega algo
  refreshAllPricesAsync();
  // Tipos de cambio de los productos en otra divisa (async; repinta si llegan)
  cargarTiposCambio();
  return result;
}
