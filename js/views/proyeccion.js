import { MESES } from "../config.js";
import {
  PROY_HORIZONTE_MAX, PROY_MESES_MIN, calcCosteMedio, calcCostes, calcImpuestoTramos, divisasSinTipo, entradasEUR,
  memoMonteCarlo, mesAlcanza, mesCruceRendimiento, mesesMuestreo, paramsMonteCarlo, percentilesPorMes, planFlujos,
  probCapitalFinal, probMetas, proyectar, sanearProy, simulateMonteCarlo, statsTotalCalc, tasaProyeccion,
} from "../calc.js";
import { drawChartMonteCarlo, drawChartProy, makeGradient } from "../charts.js";
import { saveState, state } from "../state.js";
import { aportTotal, esc, fmt, labelMes, parseNum, rerenderTrasEdicion } from "../utils.js";

// Vista Proyección: toda la cartera o los productos elegidos (sumados como una sola
// cartera), con escenarios de tasa fija y el realista (TIR histórica), plan de
// aportaciones y retiradas, costes, impuestos al vender, hitos, "¿y si…?" y Monte Carlo.
// Los ajustes viven en state.proy (KV "proyPrefs"); el motor está en calc.js.

// Importes sin céntimos: a años vista los decimales son ruido
const _nf0 = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 0, useGrouping: "always" });
const fmtE0    = (n) => _nf0.format(Math.round(n) || 0);
const pct      = (x, d = 1) => `${fmt(x * 100, d)} %`;
const conSigno = (n) => `${n >= 0 ? "+" : "−"}${fmtE0(Math.abs(n))}`;
const colorG   = (v) => v >= 0 ? "var(--green)" : "var(--red)";
const mayus    = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;

const tipHTML = (l, tip) => tip
  ? `<span class="kpi-info" tabindex="0" role="button" aria-label="Información sobre ${esc(l)}" data-tip="${esc(tip)}">i</span>` : "";
const datoHTML = (k) => `
  <div class="dato">
    <span class="dato-l">${esc(k.l)}${tipHTML(k.l, k.tip)}</span>
    <span class="dato-v"><span style="color:${k.c || "var(--text)"}">${k.v}</span>${k.s ? `<span class="dato-s">${k.s}</span>` : ""}</span>
  </div>`;
const CHEVRON = `<svg class="pl-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;

// Plegables abiertos: sobreviven al re-render de cada ajuste
const _abiertos = new Set();
const plegable = (id, titulo, resumen, contenido) => `
  <details class="plegable" data-pleg="${id}" ${_abiertos.has(id) ? "open" : ""}>
    <summary><span class="pl-tit">${titulo}${resumen ? `<span class="pl-sub">${resumen}</span>` : ""}</span>${CHEVRON}</summary>
    <div class="pl-body">${contenido}</div>
  </details>`;

const COLOR_ESC = { cons: "#6EE7B7", real: "#A78BFA", opt: "#FBBF24" };
const PERC      = [5, 25, 50, 75, 95];
const NSIMS     = 2000;
const HITOS_REDONDOS = [10000, 25000, 50000, 100000, 250000, 500000, 1e6, 2e6, 5e6, 1e7];

// Cambia ajustes de la proyección (saneados), los guarda y repinta
function ajustar(cambios) {
  state.proy = sanearProy({ ...state.proy, ...cambios });
  saveState();
  renderProyeccion();
}

export function renderProyeccion() {
  const cfg   = state.proy;
  const infl  = state.inflacion || 0;
  const h     = cfg.horizonte;
  const meses = h * 12;
  const hoyD  = new Date();
  const mesInicial = hoyD.getMonth();
  const anoDe = (m) => new Date(hoyD.getFullYear(), mesInicial + m, 1).getFullYear();
  const anos  = (n) => `${n} ${n == 1 ? "año" : "años"}`;

  // ── Ámbito: toda la cartera o los productos elegidos, sumados como una cartera ──
  const conDatos = state.productos.filter(p => (state.entradas[p.id] || []).length);
  const elegidos = new Set((cfg.seleccion || []).filter(id => conDatos.some(p => p.id === id)));
  const todo     = !elegidos.size || elegidos.size === conDatos.length;
  const sel      = todo ? conDatos : conDatos.filter(p => elegidos.has(p.id));
  const cartera  = todo ? state : { productos: sel, entradas: state.entradas, tiposCambio: state.tiposCambio };

  const filas       = statsTotalCalc(cartera);
  const valorActual = filas.at(-1)?.valor || 0;
  const ult3        = filas.slice(-3);
  const aportAuto   = ult3.length ? Math.max(0, Math.round(ult3.reduce((s, f) => s + f.aportacion, 0) / ult3.length)) : 400;
  const aport       = cfg.aportMensual ?? aportAuto;
  const tp          = tasaProyeccion(filas);   // TIR acotada; tasa null con poco historial

  // Costes de la selección: TER ponderado por valor y comisiones de compra (media mensual)
  const cst       = calcCostes(cartera);
  const ter       = valorActual > 0 ? cst.items.reduce((s, i) => s + i.costeTer, 0) / valorActual : 0;
  const comision  = cst.items.reduce((s, i) => s + i.costeCom, 0) / 12;
  const hayCostes = ter > 0 || comision > 0;
  const conCostes = cfg.costes && hayCostes;
  // Coste fiscal actual (coste medio) para el impuesto si se vende todo al final
  const costeFiscal = sel.reduce((s, p) => s + calcCosteMedio(entradasEUR(state, p)).coste, 0);

  // ── Plan de aportaciones y retiradas, y escenarios ──
  const planBase = {
    meses, aportMensual: aport, crecAport: cfg.crecAport, extraAnual: cfg.extraAnual, extraMes: cfg.extraMes,
    finAportAnos: cfg.finAportAnos, retiroDesdeAnos: cfg.retiroDesdeAnos, retiroMensual: cfg.retiroMensual,
    inflacion: infl, mesInicial,
  };
  const flujos     = planFlujos(planBase);
  const hayRetiro  = cfg.retiroDesdeAnos != null && cfg.retiroMensual > 0;
  const retiroDentro = hayRetiro && cfg.retiroDesdeAnos < h;
  const aportaAlgo = aport > 0 || cfg.extraAnual > 0;

  const enReal = cfg.vista === "real" && infl > 0;
  const defl   = (m) => Math.pow(1 + infl, m / 12);
  const ver    = (n, m) => enReal ? n / defl(m) : n;   // importe nominal del mes m → importe de la vista

  const correr = (e, fl = flujos, tasa = e.tasa) => proyectar({
    valorInicial: valorActual, tasaAnual: tasa, flujos: fl, coste: e.costes ? ter : 0,
    comision: e.costes ? comision : 0, costeInicial: costeFiscal, inflacion: infl,
  });
  const escenarios = [
    { id: "cons", nombre: "conservador", tasa: cfg.tasaCons, costes: conCostes },
    ...(tp.tasa != null ? [{ id: "real", nombre: "realista", tasa: tp.tasa, costes: false }] : []),
    { id: "opt",  nombre: "optimista",   tasa: cfg.tasaOpt,  costes: conCostes },
  ];
  escenarios.forEach(e => {
    e.r     = correr(e);
    e.vista = Float64Array.from(e.r.valor, (v, m) => ver(v, m));
  });
  const base  = escenarios.find(e => e.id === "real") || escenarios[0];
  const otros = escenarios.filter(e => e !== base);

  // Cifras al final del horizonte en la vista activa
  const fin = (e, r = e.r) => {
    const valor    = ver(r.valor[meses], meses);
    const aportado = enReal ? r.aportadoReal[meses] : r.aportado[meses];
    const retirado = enReal ? r.retiradoReal[meses] : r.retirado[meses];
    const impuesto = calcImpuestoTramos(r.valor[meses] - r.costeFiscal);
    return {
      valor, aportado, retirado, rendimiento: valor + retirado - aportado,
      neto: ver(r.valor[meses] - impuesto, meses),
      otraVista: enReal ? r.valor[meses] : r.valor[meses] / defl(meses),
    };
  };

  // ── Objetivos del ámbito: de cartera con toda la cartera; del producto si se elige uno solo ──
  const unSolo    = !todo && sel.length === 1 ? sel[0] : null;
  const objetivos = state.objetivos.filter(o => +o.meta > 0 &&
    (todo ? o.productoId == null : unSolo != null && o.productoId === unSolo.id));

  // ── Monte Carlo sobre la selección (volatilidad real de la mezcla) ──
  const mcp = !tp.insuficiente && valorActual > 0 ? paramsMonteCarlo(filas) : null;
  let mc = null;
  if (mcp) {
    const metas = objetivos.map(o => +o.meta);
    const clave = `proy|${JSON.stringify({ v: valorActual, plan: planBase, mcp, metas, n: NSIMS })}`;
    mc = memoMonteCarlo(clave, () => {
      const trays = simulateMonteCarlo({ valorInicial: valorActual, flujos, meses, mediaMensual: mcp.mediaMensual, stdMensual: mcp.stdMensual, nSims: NSIMS });
      const factor = Float64Array.from({ length: meses + 1 }, (_, m) => defl(m));
      return {
        percs: percentilesPorMes(trays, PERC),
        probs: { nominal: probMetas(trays, metas), real: probMetas(trays, metas, factor) },
        dura:  probCapitalFinal(trays),
      };
    });
  }

  // ── Líneas por producto (opcionales): cada uno a su TIR con su parte del plan ──
  const prodLineas = [], prodSinTir = [];
  if (sel.length >= 2) {
    const info = sel.map(p => {
      const ents = [...entradasEUR(state, p)].sort((a, b) => a.fecha.localeCompare(b.fecha));
      const u3   = ents.slice(-3);
      return { p, valor: ents.at(-1)?.valor || 0, tp: tasaProyeccion(ents),
               aport: u3.length ? Math.max(0, u3.reduce((s, e) => s + aportTotal(e), 0) / u3.length) : 0 };
    });
    const sumAport = info.reduce((s, i) => s + i.aport, 0);
    const sumValor = info.reduce((s, i) => s + i.valor, 0);
    info.forEach(i => {
      if (i.tp.tasa == null) { if (i.valor > 0) prodSinTir.push(i.p.nombre); return; }
      // Las aportaciones se reparten como ahora; las retiradas, según el peso en la cartera
      const pAport = sumAport > 0 ? i.aport / sumAport : (sumValor > 0 ? i.valor / sumValor : 0);
      const pValor = sumValor > 0 ? i.valor / sumValor : 0;
      const fl = flujos.map(f => f > 0 ? f * pAport : f * pValor);
      prodLineas.push({ p: i.p, r: proyectar({ valorInicial: i.valor, tasaAnual: i.tp.tasa, flujos: fl }) });
    });
  }

  // ═════════════════════════════════ HTML ═════════════════════════════════

  const subtitulo = todo ? "Toda la cartera"
    : unSolo ? esc(unSolo.nombre)
    : `${sel.length} de ${conDatos.length} productos`;

  const chipsHTML = conDatos.length > 1 ? `
    <div class="proy-chips" role="group" aria-label="Productos de la proyección">
      <button type="button" class="proy-chip" data-amb="todo" aria-pressed="${todo}">Toda la cartera</button>
      ${conDatos.map(p => `
        <button type="button" class="proy-chip" data-amb-prod="${esc(p.id)}" aria-pressed="${!todo && elegidos.has(p.id)}">
          <span class="chip-dot" style="background:${esc(p.color)}"></span>${esc(p.nombre)}
        </button>`).join("")}
    </div>` : "";

  const resumenAmbito = filas.length
    ? `Valor actual <b>${fmtE0(valorActual)}</b> · aportas <b>${fmtE0(aportAuto)}</b> al mes de media${tp.tasa != null ? ` · TIR <b>${pct(tp.tir)}</b>` : ""}`
    : "Sin entradas todavía: la proyección parte de 0 €.";

  // Controles deslizantes: la etiqueta se actualiza al arrastrar y se recalcula al soltar
  const TXT = {
    horizonte:       v => `${anos(v)} · ${anoDe(v * 12)}`,
    aportMensual:    v => `${fmtE0(v)}/mes`,
    inflacion:       v => `${fmt(v, 1)} %`,
    tasaCons:        v => `${fmt(v, 1)} % anual`,
    tasaOpt:         v => `${fmt(v, 1)} % anual`,
    crecAport:       v => +v > 0 ? `+${fmt(v, 1)} % cada año` : "Sin subida",
    finAportAnos:    v => +v >= h ? "Nunca" : `En ${anos(v)} · ${anoDe(v * 12)}`,
    retiroDesdeAnos: v => +v === 0 ? "Desde ya" : `En ${anos(v)} · ${anoDe(v * 12)}`,
  };
  const rango = (clave, label, { min, max, step, valor, texto = valor }, marcas = "") => `
    <div class="ctl">
      <div class="label-row"><label for="rg-${clave}">${label}</label><span class="val">${TXT[clave](texto)}</span></div>
      <input type="range" id="rg-${clave}" data-rango="${clave}" min="${min}" max="${max}" step="${step}" value="${valor}">
      ${marcas ? `<div class="range-marks">${marcas}</div>` : ""}
    </div>`;
  const marca = (clave, v, txt, activa) => `<button type="button" class="${activa ? "active" : ""}" data-key="${clave}" data-val="${v}">${txt}</button>`;

  const maxAport = Math.max(2000, Math.ceil(Math.max(aport, aportAuto) * 2 / 500) * 500);
  const controlesHTML = `
    <div class="proy-controls">
      ${rango("horizonte", "Horizonte", { min: 1, max: PROY_HORIZONTE_MAX, step: 1, valor: h },
        [5, 10, 20, 30, 50].map(v => marca("horizonte", v, `${v} a`, h === v)).join(""))}
      ${rango("aportMensual", "Aportación mensual", { min: 0, max: maxAport, step: 10, valor: aport },
        `<span>0 €</span>${cfg.aportMensual != null
          ? `<button type="button" class="reset" data-key="aportMensual" data-val="auto">Volver a tu media (${fmtE0(aportAuto)})</button>`
          : `<span>Tu media</span>`}<span>${fmtE0(maxAport)}</span>`)}
      ${rango("inflacion", "Inflación anual", { min: 0, max: 6, step: 0.1, valor: (infl * 100).toFixed(1) },
        [0, 2, 3, 5].map(v => marca("inflacion", v, `${v} %`, Math.abs(infl * 100 - v) < 0.05)).join(""))}
    </div>`;

  // ── Ajustes avanzados ──
  const retiroOn = cfg.retiroDesdeAnos != null;
  const resumenAv = [
    `${pct(cfg.tasaCons)} y ${pct(cfg.tasaOpt)}`,
    conCostes ? "con costes" : null,
    cfg.crecAport > 0 ? `+${pct(cfg.crecAport)} al año` : null,
    cfg.extraAnual > 0 ? `extra de ${fmtE0(cfg.extraAnual)}` : null,
    cfg.finAportAnos != null && cfg.finAportAnos < h ? `aportas hasta ${anoDe(cfg.finAportAnos * 12)}` : null,
    hayRetiro ? `retiras desde ${anoDe(cfg.retiroDesdeAnos * 12)}` : null,
  ].filter(Boolean).join(" · ");
  const costesHTML = hayCostes ? `
    <label class="chk-row">
      <input type="checkbox" data-chk="costes" ${cfg.costes ? "checked" : ""}>
      <span>Descontar costes en conservador y optimista: TER medio ${pct(ter, 2)}${comision > 0 ? ` y comisiones de ${fmtE0(comision)}/mes` : ""}</span>
    </label>` : `<p class="panel-nota">Los productos elegidos no tienen TER ni comisiones: se indican al editar cada producto.</p>`;
  const avanzadoHTML = `
    <div class="proy-grupo">
      <div class="sub-titulo">Escenarios</div>
      <div class="proy-ajustes">
        ${rango("tasaCons", "Conservador", { min: 0, max: 12, step: 0.5, valor: (cfg.tasaCons * 100).toFixed(1) })}
        ${rango("tasaOpt", "Optimista", { min: 0, max: 15, step: 0.5, valor: (cfg.tasaOpt * 100).toFixed(1) })}
      </div>
      ${costesHTML}
    </div>
    <div class="proy-grupo">
      <div class="sub-titulo">Aportaciones</div>
      <div class="proy-ajustes">
        ${rango("crecAport", "Subida anual de la aportación", { min: 0, max: 10, step: 0.5, valor: (cfg.crecAport * 100).toFixed(1) })}
        ${rango("finAportAnos", "Dejar de aportar", { min: 1, max: h, step: 1, valor: Math.min(cfg.finAportAnos ?? h, h), texto: cfg.finAportAnos ?? h })}
        <div class="field">
          <label for="pxExtra">Aportación extra anual (€)</label>
          <input type="text" inputmode="decimal" id="pxExtra" data-num="extraAnual" value="${cfg.extraAnual || ""}" placeholder="0">
        </div>
        <div class="field">
          <label for="pxExtraMes">Mes del extra</label>
          <select id="pxExtraMes" data-sel="extraMes">
            ${MESES.map((m, i) => `<option value="${i + 1}" ${cfg.extraMes === i + 1 ? "selected" : ""}>${m}</option>`).join("")}
          </select>
        </div>
      </div>
      <p class="panel-nota">El extra sube cada año como la aportación. Al empezar a retirar dejas de aportar.</p>
    </div>
    <div class="proy-grupo">
      <div class="sub-titulo">Retirada</div>
      <label class="chk-row">
        <input type="checkbox" data-chk="retiro" ${retiroOn ? "checked" : ""}>
        <span>Retirar dinero de la cartera</span>
      </label>
      ${retiroOn ? `
        <div class="proy-ajustes">
          ${rango("retiroDesdeAnos", "Empezar a retirar", { min: 0, max: Math.max(0, h - 1), step: 1, valor: Math.min(cfg.retiroDesdeAnos, Math.max(0, h - 1)), texto: cfg.retiroDesdeAnos })}
          <div class="field">
            <label for="pxRetiro">Retirada mensual (€ de hoy)</label>
            <input type="text" inputmode="decimal" id="pxRetiro" data-num="retiroMensual" value="${cfg.retiroMensual || ""}" placeholder="${state.fireGasto || 2000}">
          </div>
        </div>
        <p class="panel-nota">La retirada sube cada año con la inflación (${pct(infl)}) para mantener su poder adquisitivo.</p>` : ""}
    </div>`;

  // ── Escenarios ──
  const notaEscenario = (e, f) => {
    const notas = [];
    if (e.costes) notas.push(`Tras costes: ${pct((1 + e.tasa) * (1 - ter) - 1, 2)} anual${comision > 0 ? ` y ${fmtE0(comision)}/mes de comisiones` : ""}`);
    if (e.id === "real") notas.push(tp.acotada ? `Tu TIR (${pct(tp.tir)}) acotada` : "Tu TIR histórica");
    if (retiroDentro) notas.push(e.r.agotadoMes != null
      ? `Retiras ${fmtE0(f.retirado)} y el capital se agota en ${anoDe(e.r.agotadoMes)}`
      : `Retiras ${fmtE0(f.retirado)}`);
    return notas.length ? `<div class="scen-nota">${notas.join(" · ")}</div>` : "";
  };
  const escenariosHTML = escenarios.map(e => {
    const f = fin(e);
    return `
      <div class="scenario scen-${e.id}">
        <div class="scen-head">
          <div>
            <div class="scen-label">${mayus(e.nombre)}</div>
            <div class="scen-value">${fmtE0(f.valor)}</div>
            ${infl > 0 ? `<div class="scen-real-eur">${enReal ? `${fmtE0(f.otraVista)} nominales` : `≈ ${fmtE0(f.otraVista)} en € de hoy`}</div>` : ""}
          </div>
          <span class="scen-tag">${pct(e.tasa)}</span>
        </div>
        <div class="scen-grid">
          <div><div class="l">Aportado</div><div class="v" style="color:var(--dim)">${fmtE0(f.aportado)}</div></div>
          <div><div class="l">Rendimiento</div><div class="v">${fmtE0(f.rendimiento)}</div></div>
          <div><div class="l">Neto si vendes</div><div class="v">${fmtE0(f.neto)}</div></div>
        </div>
        ${notaEscenario(e, f)}
      </div>`;
  }).join("");

  // ── Hitos ──
  const txtAno = (m) => m == null ? "—" : `${anoDe(m)}`;
  const enOtros = (fn) => mayus(otros.map(e => `${e.nombre} ${fn(e)}`).join(" · "));
  const hitoMeta = (l, meta, prob) => {
    if (valorActual >= meta) return { l, v: "Conseguido", c: "var(--green)" };
    const m = mesAlcanza(base.vista, meta);
    const s = enOtros(e => txtAno(mesAlcanza(e.vista, meta))) + (prob != null ? ` · ${fmt(prob, 0)} % de probabilidad` : "");
    return { l, v: m == null ? `Después de ${anoDe(meses)}` : `${anoDe(m)}`, c: m == null ? "var(--dim)" : null, s };
  };
  const hitos = [];
  const probs = mc ? (enReal ? mc.probs.real : mc.probs.nominal) : null;
  objetivos.forEach((o, i) => hitos.push(hitoMeta(`${o.nombre} · ${fmtE0(+o.meta)}`, +o.meta, probs?.[i])));
  const metasObj = new Set(objetivos.map(o => +o.meta));
  HITOS_REDONDOS.filter(x => x > valorActual && !metasObj.has(x)).slice(0, 3)
    .forEach(x => hitos.push(hitoMeta(`Llegar a ${fmtE0(x)}`, x)));
  if (aportaAlgo) {
    const cruce = (e) => mesCruceRendimiento(e.r.valor, flujos, e.r.tasaMensual);
    const m = cruce(base);
    hitos.push({
      l: "Tu cartera gana más de lo que aportas",
      tip: "Primer mes en que lo que se espera que gane la cartera en un mes supera lo que aportas ese mes.",
      v: m == null ? "Fuera del horizonte" : m === 1 ? "Ya ocurre" : `${anoDe(m)}`,
      c: m == null ? "var(--dim)" : null,
      s: enOtros(e => { const x = cruce(e); return x === 1 ? "ya" : txtAno(x); }),
    });
  }
  // Renta sostenible con la regla de FIRE: al final o, con retirada, el año en que empieza
  const regla    = state.fireRegla || 0.04;
  const reglaTxt = fmt(regla * 100, regla * 1000 % 10 ? 1 : 0);
  if (retiroDentro) {
    const mR      = cfg.retiroDesdeAnos * 12;
    const renta   = (e) => e.vista[mR] * regla / 12;
    const planeas = ver(-flujos[mR + 1], mR + 1);
    hitos.push({
      l: `Renta al ${reglaTxt} % al empezar a retirar`,
      tip: "Lo que podrías retirar cada mes sin agotar el capital, con la regla de retirada del Plan FIRE, el año en que empiezas a retirar. Compárala con la retirada que planeas.",
      v: `${fmtE0(renta(base))}/mes`,
      s: `Planeas ${fmtE0(planeas)}/mes · ${enOtros(e => fmtE0(renta(e))).toLowerCase()}`,
    });
    const agota = (e) => e.r.agotadoMes != null ? `${anoDe(e.r.agotadoMes)}` : "no";
    hitos.push({
      l: "El capital se agota",
      v: base.r.agotadoMes != null ? `${anoDe(base.r.agotadoMes)}` : "No se agota",
      s: enOtros(agota) + (mc ? ` · ${fmt(mc.dura, 0)} % de que no se agote` : ""),
    });
  } else {
    hitos.push({
      l: `Renta al ${reglaTxt} % al final`,
      tip: "Lo que podrías retirar cada mes al final del horizonte con la regla de retirada del Plan FIRE.",
      v: `${fmtE0(fin(base).valor * regla / 12)}/mes`,
      s: enOtros(e => fmtE0(fin(e).valor * regla / 12)),
    });
  }

  // ── ¿Y si…? (sobre el escenario base) ──
  const valorBase = fin(base).valor;
  const variantes = [
    { l: "Aportar 100 € más al mes", r: correr(base, planFlujos({ ...planBase, aportMensual: aport + 100 })) },
    { l: "Rentabilidad 1 punto mayor", r: correr(base, flujos, base.tasa + 0.01) },
    { l: "Rentabilidad 1 punto menor", r: correr(base, flujos, base.tasa - 0.01) },
    { l: "No aportar el próximo año",  r: correr(base, planFlujos({ ...planBase, retrasoMeses: 12 })) },
  ].map(x => { const v = fin(base, x.r).valor; return { ...x, total: v, dif: v - valorBase }; })
   .filter(x => Math.abs(x.dif) >= 1);

  // ── Año a año (escenario base) ──
  const conRetiro = retiroDentro;
  const filasTabla = [];
  for (let m = 12; m <= meses; m += 12) filasTabla.push(m);
  const tablaHTML = `
    <div class="tabla-scroll">
      <table class="proy-tabla">
        <thead><tr><th>Año</th><th>Aportado</th>${conRetiro ? "<th>Retirado</th>" : ""}<th>Rendimiento</th><th>Valor</th></tr></thead>
        <tbody>
          ${filasTabla.map(m => {
            const r = base.r;
            const ap  = enReal ? r.aportadoReal[m] : r.aportado[m];
            const ret = enReal ? r.retiradoReal[m] : r.retirado[m];
            const val = ver(r.valor[m], m);
            return `<tr><td>${anoDe(m)}</td><td>${fmtE0(ap)}</td>${conRetiro ? `<td>${fmtE0(ret)}</td>` : ""}<td>${fmtE0(val + ret - ap)}</td><td>${fmtE0(val)}</td></tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>`;

  // ── Avisos ──
  const avisos = [];
  if (tp.insuficiente && filas.length)
    avisos.push(`El escenario realista y el Monte Carlo necesitan ${PROY_MESES_MIN} meses de historial${todo ? "" : " de los productos elegidos"} (hay ${tp.meses}): con menos, la rentabilidad pasada es sobre todo ruido.`);
  if (tp.acotada)
    avisos.push(`La TIR histórica (${pct(tp.tir)}) se acota a ${pct(tp.tasa)} en el escenario realista: es poco probable sostenerla durante décadas.`);
  if (cfg.verProductos && prodSinTir.length)
    avisos.push(`Sin línea propia por tener menos de ${PROY_MESES_MIN} meses: ${prodSinTir.map(esc).join(", ")}.`);
  const sinTipo = divisasSinTipo(cartera);
  if (sinTipo.length)
    avisos.push(`Sin tipo de cambio para ${sinTipo.map(esc).join(", ")}: esos importes se suman sin pasar a euros.`);
  if (hayRetiro && !retiroDentro)
    avisos.push(`La retirada empieza en ${anoDe(cfg.retiroDesdeAnos * 12)}, después del horizonte: amplíalo para verla.`);
  if (!todo && !unSolo && state.objetivos.length)
    avisos.push("Con varios productos elegidos no se muestran objetivos: son de toda la cartera o de un producto.");

  const html = `
    <div class="title-row">
      <div>
        <h2>Proyección</h2>
        <div class="subtitle">${subtitulo}</div>
      </div>
    </div>

    ${chipsHTML}
    <p class="proy-resumen">${resumenAmbito}</p>

    ${controlesHTML}

    <section class="panel panel-plegables">
      ${plegable("avanzado", "Ajustes avanzados", resumenAv, avanzadoHTML)}
    </section>

    <section class="panel">
      <div class="proy-res-head">
        <div class="panel-title">En ${anoDe(meses)}</div>
        ${infl > 0 ? `
          <div class="toggle" role="group" aria-label="Importes">
            <button type="button" class="${enReal ? "" : "active"}" data-key="vista" data-val="nominal" aria-pressed="${!enReal}">Nominal</button>
            <button type="button" class="${enReal ? "active" : ""}" data-key="vista" data-val="real" aria-pressed="${enReal}">€ de hoy</button>
          </div>` : ""}
      </div>
      <div class="scenarios">${escenariosHTML}</div>
    </section>

    <section class="panel">
      <div class="panel-title">Evolución${enReal ? ` <span class="panel-aux">€ de hoy</span>` : ""}</div>
      <div class="chart-box tall"><canvas id="chartProy"></canvas></div>
      ${prodLineas.length ? `
        <div class="proy-chart-acts">
          <button type="button" class="proy-chip" data-toggle="verProductos" aria-pressed="${cfg.verProductos}">Ver cada producto</button>
        </div>
        ${cfg.verProductos ? `<p class="panel-nota">Cada producto crece a su propia TIR con su parte de la aportación actual: sus líneas no suman exactamente el realista.</p>` : ""}` : ""}
    </section>

    <section class="panel">
      <div class="panel-title">Hitos <span class="panel-aux">Escenario ${base.nombre}</span></div>
      <div class="lista proy-lista">${hitos.map(datoHTML).join("")}</div>
    </section>

    ${mc ? `
      <section class="panel">
        <div class="panel-title">Monte Carlo <span class="panel-aux">${fmt(NSIMS, 0)} trayectorias</span></div>
        <div class="mc-cards">
          ${[["P5 · pesimista", 0, "5 % de los escenarios queda por debajo", "mc-low"],
             ["P50 · mediana", 2, "Resultado más probable", "mc-mid"],
             ["P95 · optimista", 4, "5 % de los escenarios queda por encima", "mc-high"]].map(([l, i, s, cls]) => `
            <div class="mc-card ${cls}">
              <div class="mc-card-label">${l}</div>
              <div class="mc-card-value">${fmtE0(ver(mc.percs[i][meses], meses))}</div>
              <div class="mc-card-sub">${s}</div>
            </div>`).join("")}
        </div>
        <div class="chart-box tall"><canvas id="chartMC"></canvas></div>
        <p class="mc-foot">Volatilidad mensual histórica ${fmt(mcp.stdMensual * 100)} % · retorno medio ${fmt(mcp.mediaMensual * 100)} % al mes${mcp.mediaAcotada ? " (acotado)" : ""}</p>
      </section>` : ""}

    ${variantes.length ? `
      <section class="panel">
        <div class="panel-title">¿Y si…? <span class="panel-aux">En ${anoDe(meses)}, escenario ${base.nombre}</span></div>
        <div class="lista proy-lista">${variantes.map(x => datoHTML({ l: x.l, v: conSigno(x.dif), c: colorG(x.dif), s: `Total ${fmtE0(x.total)}` })).join("")}</div>
      </section>` : ""}

    <section class="panel panel-plegables">
      ${plegable("tabla", "Año a año", `Escenario ${base.nombre} · ${enReal ? "€ de hoy" : "nominal"}`, tablaHTML)}
    </section>

    ${avisos.map(a => `<p class="disclaimer">⚠ ${a}</p>`).join("")}
    ${conCostes || tp.tasa != null ? `<p class="disclaimer">El realista y el Monte Carlo salen de tus valores reales, que ya llevan los costes descontados${conCostes ? "; el TER y las comisiones solo se restan en conservador y optimista" : ""}.</p>` : ""}
    <p class="disclaimer">«Neto si vendes»: impuesto del ahorro (tramos de 2026) sobre la plusvalía, por coste medio, si vendieras todo al final. Las retiradas se muestran brutas.</p>
    ${infl > 0 ? `<p class="disclaimer">«€ de hoy» descuenta una inflación anual del ${fmt(infl * 100, 1)} % para reflejar el poder adquisitivo actual.</p>` : ""}
    <p class="disclaimer">Proyección orientativa. No constituye asesoramiento financiero. Rentabilidades pasadas no garantizan resultados futuros.</p>`;

  const main = document.querySelector("#main");
  main.innerHTML = html;
  const enMain = (sel) => [...main.querySelectorAll(sel)];

  // ═════════════════════════════════ Eventos ═════════════════════════════════

  // Selección: "Toda la cartera" o productos sueltos (al cambiarla, la aportación vuelve a la media)
  enMain("[data-amb]").forEach(b => b.onclick = () => ajustar({ seleccion: null, aportMensual: null }));
  enMain("[data-amb-prod]").forEach(b => b.onclick = () => {
    const id  = b.dataset.ambProd;
    const ids = new Set(todo ? [] : elegidos);
    if (todo) ids.add(id); else if (ids.has(id)) ids.delete(id); else ids.add(id);
    const lista = conDatos.filter(p => ids.has(p.id)).map(p => p.id);
    ajustar({ seleccion: lista.length && lista.length < conDatos.length ? lista : null, aportMensual: null });
  });

  // Deslizadores: al arrastrar solo cambia la etiqueta (re-renderizar cortaba el arrastre)
  enMain("[data-rango]").forEach(el => {
    const clave = el.dataset.rango;
    el.oninput = () => {
      const val = el.closest(".ctl")?.querySelector(".val");
      if (val) val.textContent = TXT[clave](+el.value);
    };
    el.onchange = () => aplicarValor(clave, +el.value);
  });
  enMain("[data-key]").forEach(b => b.onclick = () => {
    const v = b.dataset.val;
    aplicarValor(b.dataset.key, v === "auto" ? null : (b.dataset.key === "vista" ? v : +v));
  });
  function aplicarValor(clave, v) {
    if (clave === "inflacion") { state.inflacion = v / 100; saveState(); renderProyeccion(); return; }
    if (["tasaCons", "tasaOpt", "crecAport"].includes(clave)) return ajustar({ [clave]: v / 100 });
    if (clave === "finAportAnos") return ajustar({ finAportAnos: v >= h ? null : v });
    ajustar({ [clave]: v });
  }

  enMain("[data-chk]").forEach(c => c.onchange = () => {
    if (c.dataset.chk === "costes") return ajustar({ costes: c.checked });
    if (c.dataset.chk === "retiro") return ajustar(c.checked
      ? { retiroDesdeAnos: Math.max(0, Math.min(h - 1, Math.round(h / 2))), retiroMensual: cfg.retiroMensual || state.fireGasto || 2000 }
      : { retiroDesdeAnos: null });
  });
  enMain("[data-toggle]").forEach(b => b.onclick = () => ajustar({ [b.dataset.toggle]: !cfg[b.dataset.toggle] }));
  // Importes: se aplican al confirmar (Enter o salir del campo) para no perder el foco al teclear
  enMain("[data-num]").forEach(inp => inp.onchange = () => {
    const v = parseNum(inp.value, true);
    state.proy = sanearProy({ ...state.proy, [inp.dataset.num]: Number.isFinite(v) && v > 0 ? v : 0 });
    saveState();
    rerenderTrasEdicion(() => { if (state.tab === "proyeccion") renderProyeccion(); });
  });
  enMain("[data-sel]").forEach(s => s.onchange = () => ajustar({ [s.dataset.sel]: +s.value }));
  enMain("details[data-pleg]").forEach(d => d.ontoggle = () => {
    if (d.open) _abiertos.add(d.dataset.pleg); else _abiertos.delete(d.dataset.pleg);
  });

  // ═════════════════════════════════ Gráficos ═════════════════════════════════

  const ms = mesesMuestreo(meses);
  const labels = ms.map(m => {
    if (m === 0) return "Hoy";
    const d = new Date(hoyD.getFullYear(), mesInicial + m, 1);
    return meses > 36 ? `${d.getFullYear()}` : labelMes(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  });
  const enPuntos  = (serie) => ms.map(m => Math.round(serie[m]));
  const aportados = ms.map(m => Math.round(enReal ? base.r.aportadoReal[m] : base.r.aportado[m]));
  const relleno   = (color, a) => (c) => c.chart.chartArea ? makeGradient(c.chart.ctx, color, c.chart.chartArea, a) : "transparent";

  const datasets = [
    { label: "Aportado", data: aportados, borderColor: "#6B7280", borderWidth: 1.5, borderDash: [4, 3],
      backgroundColor: relleno("#6B7280", 0.12), tension: 0.3, fill: true, pointRadius: 0 },
    ...escenarios.map(e => e.id === "real"
      ? { label: `Realista ${pct(e.tasa)}`, data: enPuntos(e.vista), borderColor: COLOR_ESC.real, borderWidth: 2.5,
          borderDash: [6, 2], backgroundColor: "transparent", tension: 0.3, fill: false, pointRadius: 0 }
      : { label: `${mayus(e.nombre)} ${pct(e.tasa)}`, data: enPuntos(e.vista), borderColor: COLOR_ESC[e.id], borderWidth: 2,
          backgroundColor: relleno(COLOR_ESC[e.id], e.id === "opt" ? 0.18 : 0.14), tension: 0.3, fill: true, pointRadius: 0 }),
  ];
  if (cfg.verProductos) prodLineas.forEach(({ p, r }) => datasets.push({
    label: p.nombre, data: ms.map(m => Math.round(ver(r.valor[m], m))), borderColor: p.color, borderWidth: 1.5,
    borderDash: [3, 3], backgroundColor: "transparent", tension: 0.3, fill: false, pointRadius: 0,
  }));
  // Metas dentro del rango del gráfico (una muy lejana aplastaría las líneas; sigue en Hitos)
  const maxGrafico = Math.max(...datasets.flatMap(d => d.data));
  objetivos.filter(o => +o.meta <= maxGrafico * 1.25).forEach(o => datasets.push({
    label: `Meta: ${o.nombre}`, data: ms.map(() => +o.meta), borderColor: "rgba(142,142,150,0.55)", borderWidth: 1,
    borderDash: [8, 4], backgroundColor: "transparent", pointRadius: 0, fill: false, tension: 0,
  }));
  // drawChartProy/drawChartMonteCarlo destruyen la instancia previa (este
  // re-render no pasa por render() → destroyAllCharts()).
  drawChartProy(labels, datasets);
  if (mc) drawChartMonteCarlo(labels, mc.percs.map(serie => ms.map(m => Math.round(ver(serie[m], m)))), aportados);
}
