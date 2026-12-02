// Tests de los cálculos (js/calc.js) y del parseo de importes (js/utils.js).
// Sin dependencias: `node --test` (Node ≥ 20). También se ejecutan en el
// despliegue (.github/workflows/pages.yml): si alguno falla, no se publica.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  PROY_DEFAULTS, PROY_TASA_MAX, PROY_TASA_MIN, acotarMediaMensual, calcCosteMedio, calcCostes, calcImpuestoTramos,
  calcMaxDrawdown, calcPendientes, calcStats, calcStreakProducto, calcStreakTotal, calcTIR,
  calcVolatilidad, divisasSinTipo, memoMonteCarlo, entradasEUR, filtrarFilas, invalidateStatsCache, tipoCambio, mesesHistorial, posicionPrevia, simulateMonteCarlo,
  mesAlcanza, mesCruceRendimiento, mesesMuestreo, paramsMonteCarlo, planFlujos, probCapitalFinal, probMetas, proyectar, sanearProy,
  statsTotalCalc, tasaMensualEq, tasaProyeccion,
} from "../js/calc.js";
import { oscurecerHasta, parseNum } from "../js/utils.js";

const cerca = (real, esperado, tol = 1e-6, msg) =>
  assert.ok(Math.abs(real - esperado) <= tol, msg ?? `${real} ≠ ${esperado} (±${tol})`);

// n meses consecutivos desde `desde` (YYYY-MM); f(i) da el resto de campos
function serie(desde, n, f) {
  const [y, m] = desde.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(y, m - 1 + i, 1);
    return { fecha: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, manual: 0, saveback: 0, roundup: 0, valor: 0, ...f(i) };
  });
}

describe("calcTIR", () => {
  test("una aportación que crece un 10% en un año", () => {
    const tir = calcTIR([
      { fecha: "2025-01", manual: 1000, valor: 1000 },
      { fecha: "2026-01", manual: 0,    valor: 1100 },
    ]);
    cerca(tir, 0.10, 1e-6);
  });

  test("sin rentabilidad → 0", () => {
    const tir = calcTIR(serie("2025-01", 12, i => ({ manual: 100, valor: 100 * (i + 1) })));
    cerca(tir, 0, 1e-6);
  });

  test("las rentas cobradas suben la TIR", () => {
    const ents = [
      { fecha: "2025-01", manual: 1000, valor: 1000 },
      { fecha: "2025-07", manual: 0,    valor: 1000, dividendo: 50 },
      { fecha: "2026-01", manual: 0,    valor: 1000 },
    ];
    const sinRenta = calcTIR(ents.map(e => ({ ...e, dividendo: 0 })));
    cerca(sinRenta, 0, 1e-6);
    assert.ok(calcTIR(ents) > 0.045 && calcTIR(ents) < 0.055, `TIR con renta: ${calcTIR(ents)}`);
  });

  test("un producto que empieza con dinero ya invertido: la posición previa no es rentabilidad", () => {
    // Primer registro: aporta 100 pero ya valía 5.100 → 5.000 de posición previa
    const ents = serie("2025-01", 13, i => ({ manual: 100, valor: 5000 + 100 * (i + 1) }));
    cerca(calcTIR(ents), 0, 1e-6);
    // Desordenadas también (calcTIR ordena por fecha)
    cerca(calcTIR([...ents].reverse()), 0, 1e-6);
  });

  test("datos insuficientes → null", () => {
    assert.equal(calcTIR([]), null);
    assert.equal(calcTIR([{ fecha: "2025-01", manual: 0, valor: 0 }]), null);
  });
});

describe("calcStats", () => {
  const filas = calcStats([
    { fecha: "2025-02", manual: 100, valor: 1250 },
    { fecha: "2025-01", manual: 1000, saveback: 5, roundup: 1, valor: 1006 },
  ]);

  test("ordena por fecha y acumula por tipo", () => {
    assert.deepEqual(filas.map(f => f.fecha), ["2025-01", "2025-02"]);
    assert.equal(filas[1].acumAportado, 1106);
    assert.equal(filas[1].acumManual, 1100);
    assert.equal(filas[1].acumSaveback, 5);
    assert.equal(filas[1].ganancia, 1250 - 1106);
  });

  test("la posición previa del primer mes cuenta como aportado", () => {
    const f = calcStats([
      { fecha: "2025-01", manual: 100, valor: 5100 },
      { fecha: "2025-02", manual: 100, valor: 5300 },
    ]);
    assert.equal(f[0].acumPrevia, 5000);
    assert.equal(f[0].ganancia, 0);
    assert.equal(f[1].acumAportado, 5200);
    assert.equal(f[1].ganancia, 100);
    assert.equal(posicionPrevia({ fecha: "2025-03", manual: 50, valor: 999 }, 1), 0);   // solo el primer mes
    assert.equal(posicionPrevia({ flujoExtra: 7, manual: 1, valor: 999 }, 0), 7);      // Total: ya calculada
  });

  test("rentabilidad mensual Modified Dietz", () => {
    assert.equal(filas[0].rentMes, null);
    cerca(filas[1].rentMes, (1250 - 100 - 1006) / (1006 + 50) * 100);
  });

  test("el mes del dividendo no es una pérdida", () => {
    const f = calcStats([
      { fecha: "2025-01", manual: 1000, valor: 1000 },
      { fecha: "2025-02", manual: 0, valor: 970, dividendo: 30 },
    ]);
    cerca(f[1].rentMes, 0);
    assert.equal(f[1].ganancia, -30);         // la ganancia es solo revalorización
    assert.equal(f[1].acumDividendos, 30);
  });
});

describe("statsTotalCalc", () => {
  test("arrastra el último valor de cada producto y suma por mes", () => {
    const cartera = {
      productos: [{ id: "a" }, { id: "b" }],
      entradas: {
        a: serie("2025-01", 3, i => ({ manual: 100, valor: 100 * (i + 1) })),
        b: [{ fecha: "2025-02", manual: 50, valor: 50 }],
      },
    };
    const t = statsTotalCalc(cartera);
    assert.deepEqual(t.map(f => f.valor), [100, 250, 350]);   // b se arrastra en marzo
    assert.deepEqual(t.map(f => f.aportacion), [100, 150, 100]);
  });

  test("la posición previa de un producto nuevo es capital, no ganancia", () => {
    invalidateStatsCache();
    const cartera = {
      productos: [{ id: "a" }, { id: "b" }],
      entradas: {
        a: serie("2025-01", 13, () => ({ manual: 100 })).map((e, i) => ({ ...e, valor: 100 * (i + 1) })),
        b: [{ fecha: "2025-06", manual: 100, valor: 5100 }],   // entra con 5.000 € ya invertidos
      },
    };
    const t = statsTotalCalc(cartera);
    const ult = t.at(-1);
    assert.equal(ult.acumPrevia, 5000);
    assert.equal(ult.ganancia, 0);
    cerca(calcTIR(t), 0, 1e-6);
  });

  test("usa la caché solo para el mismo objeto cartera", () => {
    const c1 = { productos: [{ id: "a" }], entradas: { a: [{ fecha: "2025-01", manual: 1, valor: 1 }] } };
    const c2 = { productos: [{ id: "a" }], entradas: { a: [{ fecha: "2025-01", manual: 2, valor: 2 }] } };
    assert.equal(statsTotalCalc(c1).at(-1).valor, 1);
    assert.equal(statsTotalCalc(c2).at(-1).valor, 2);
  });
});

describe("calcCosteMedio (ventas parciales)", () => {
  test("una venta resta la parte proporcional del coste", () => {
    const r = calcCosteMedio([
      { fecha: "2024-01", manual: 1000, valor: 1000 },
      { fecha: "2024-06", manual: 0, valor: 2000 },
      { fecha: "2025-03", manual: -1000, valor: 1000 },   // vende la mitad
    ]);
    cerca(r.coste, 500);
    cerca(r.realizada, 500);
    assert.deepEqual(Object.keys(r.realizadaPorAno), ["2025"]);
  });

  test("venta con pérdidas → plusvalía negativa", () => {
    const r = calcCosteMedio([
      { fecha: "2024-01", manual: 1000, valor: 1000 },
      { fecha: "2024-02", manual: -400, valor: 400 },     // valía 800: vende la mitad
    ]);
    cerca(r.coste, 500);
    cerca(r.realizada, -100);
  });

  test("sin ventas el coste es lo aportado", () => {
    const r = calcCosteMedio(serie("2025-01", 5, i => ({ manual: 100, saveback: 2, valor: 102 * (i + 1) })));
    cerca(r.coste, 510);
    assert.equal(r.realizada, 0);
  });

  test("la posición previa entra al coste por su valor al registrarla", () => {
    const r = calcCosteMedio([
      { fecha: "2025-01", manual: 100, valor: 5100 },
      { fecha: "2025-02", manual: 100, valor: 5300 },
    ]);
    cerca(r.coste, 5200);
  });
});

describe("proyecciones", () => {
  test("tasaMensualEq capitaliza a la tasa anual efectiva", () => {
    cerca(Math.pow(1 + tasaMensualEq(0.1), 12), 1.1, 1e-12);
  });

  test("proyectar al 0% suma las aportaciones", () => {
    const r = proyectar({ valorInicial: 1000, tasaAnual: 0, flujos: planFlujos({ meses: 24, aportMensual: 100 }) });
    assert.equal(r.valor.at(-1), 1000 + 100 * 24);
    assert.equal(r.aportado.at(-1), 1000 + 100 * 24);
    assert.equal(r.agotadoMes, null);
  });

  test("proyectar sin aportaciones crece a la tasa anual", () => {
    const r = proyectar({ valorInicial: 1000, tasaAnual: 0.12, flujos: planFlujos({ meses: 12 }) });
    cerca(r.valor.at(-1), 1120, 1e-9);
  });

  test("el TER se descuenta de la rentabilidad y la comisión de cada aportación", () => {
    const flujos = planFlujos({ meses: 12 });
    cerca(proyectar({ valorInicial: 1000, tasaAnual: 0.10, coste: 0.01, flujos }).valor.at(-1), 1000 * 1.1 * 0.99, 1e-9);
    const r = proyectar({ valorInicial: 0, tasaAnual: 0, flujos: planFlujos({ meses: 12, aportMensual: 100 }), comision: 2 });
    assert.equal(r.valor.at(-1), 98 * 12);
    assert.equal(r.aportado.at(-1), 100 * 12);   // la comisión sale de tu bolsillo
  });
});

describe("plan de aportaciones y retiradas", () => {
  test("la aportación sube cada 12 meses", () => {
    const f = planFlujos({ meses: 24, aportMensual: 100, crecAport: 0.1 });
    assert.equal(f[0], 0);
    assert.equal(f[12], 100);
    cerca(f[13], 110, 1e-9);
    cerca(f[24], 110, 1e-9);
  });

  test("extra anual en su mes del calendario", () => {
    // Hoy es noviembre (10): el mes 1 es diciembre
    const f = planFlujos({ meses: 14, aportMensual: 100, extraAnual: 500, extraMes: 12, mesInicial: 10 });
    assert.equal(f[1], 600);
    assert.equal(f[2], 100);
    assert.equal(f[13], 600);
  });

  test("dejar de aportar y no aportar los primeros meses", () => {
    const f = planFlujos({ meses: 36, aportMensual: 100, finAportAnos: 2 });
    assert.equal(f[24], 100);
    assert.equal(f[25], 0);
    const g = planFlujos({ meses: 24, aportMensual: 100, retrasoMeses: 12 });
    assert.equal(g[12], 0);
    assert.equal(g[13], 100);
  });

  test("al retirar se deja de aportar y la retirada sube con la inflación", () => {
    const f = planFlujos({ meses: 36, aportMensual: 100, retiroDesdeAnos: 2, retiroMensual: 1000, inflacion: 0.02 });
    assert.equal(f[24], 100);
    cerca(f[25], -1000 * Math.pow(1.02, 25 / 12), 1e-9);
    cerca(f[36], -1000 * 1.02 ** 3, 1e-9);
  });

  test("sin importe de retirada no hay fase de retirada", () => {
    const f = planFlujos({ meses: 24, aportMensual: 100, retiroDesdeAnos: 1, retiroMensual: 0 });
    assert.equal(f[24], 100);
  });

  test("el capital se agota y el coste fiscal sale en proporción", () => {
    const flujos = planFlujos({ meses: 12, retiroDesdeAnos: 0, retiroMensual: 400 });
    const r = proyectar({ valorInicial: 1000, tasaAnual: 0, flujos, costeInicial: 500 });
    assert.equal(r.agotadoMes, 3);           // 1000 → 600 → 200 → 0
    assert.equal(r.retirado.at(-1), 1000);   // no se retira más de lo que hay
    assert.equal(r.valor.at(-1), 0);
    cerca(r.costeFiscal, 0, 1e-9);
    // Una retirada del 40% se lleva el 40% del coste
    const r2 = proyectar({ valorInicial: 1000, tasaAnual: 0, flujos: planFlujos({ meses: 1, retiroDesdeAnos: 0, retiroMensual: 400 }), costeInicial: 500 });
    cerca(r2.costeFiscal, 300, 1e-9);
  });

  test("€ de hoy: lo aportado se deflacta en su mes", () => {
    const r = proyectar({ valorInicial: 0, tasaAnual: 0, flujos: planFlujos({ meses: 12, aportMensual: 100 }), inflacion: 0.02 });
    cerca(r.aportadoReal[12], Array.from({ length: 12 }, (_, i) => 100 / Math.pow(1.02, (i + 1) / 12)).reduce((s, v) => s + v, 0), 1e-9);
  });

  test("muestreo, hitos y cruce del rendimiento", () => {
    assert.deepEqual(mesesMuestreo(24), [0, 3, 6, 9, 12, 15, 18, 21, 24]);
    assert.deepEqual(mesesMuestreo(60), [0, 12, 24, 36, 48, 60]);
    assert.equal(mesAlcanza([0, 5, 10, 15], 10), 2);
    assert.equal(mesAlcanza([0, 5], 10), null);
    // 12.000 € al 1% mensual rinden 120 €: superan una aportación de 100 €
    const valor = Float64Array.from([12000, 12220]);
    assert.equal(mesCruceRendimiento(valor, Float64Array.from([0, 100]), 0.01), 1);
    assert.equal(mesCruceRendimiento(valor, Float64Array.from([0, 200]), 0.01), null);
  });

  test("Monte Carlo con el plan: sin volatilidad coincide con la proyección", () => {
    const flujos = planFlujos({ meses: 24, aportMensual: 100, crecAport: 0.05, retiroDesdeAnos: 1, retiroMensual: 50 });
    const [t] = simulateMonteCarlo({ valorInicial: 1000, flujos, meses: 24, mediaMensual: tasaMensualEq(0.07), stdMensual: 0, nSims: 1 });
    const r = proyectar({ valorInicial: 1000, tasaAnual: 0.07, flujos });
    cerca(t[24], r.valor[24], 1e-6);
  });

  test("probabilidad de metas y de que dure el capital", () => {
    const trays = [Float64Array.from([0, 50, 120]), Float64Array.from([0, 80, 60]), Float64Array.from([0, 10, 0])];
    const [p100, p60] = probMetas(trays, [100, 60]);
    cerca(p100, 100 / 3, 1e-9);
    cerca(p60, 200 / 3, 1e-9);
    // En € de hoy (deflactor ×2 en el mes 2) los 120 € de la primera valen 60: ya nadie llega a 100
    assert.deepEqual(probMetas(trays, [100], [1, 1, 2]), [0]);
    cerca(probCapitalFinal(trays), 200 / 3, 1e-9);
  });

  test("paramsMonteCarlo pide 6 meses y acota la media", () => {
    assert.equal(paramsMonteCarlo([{ rentMes: 1 }, { rentMes: 2 }]), null);
    const p = paramsMonteCarlo(Array.from({ length: 8 }, (_, i) => ({ rentMes: i % 2 ? 10 : 8 })));
    assert.equal(p.mediaAcotada, true);
    cerca(p.mediaMensual, tasaMensualEq(PROY_TASA_MAX), 1e-12);
  });
});

describe("ajustes de proyección", () => {
  test("valores por defecto y saneado", () => {
    assert.deepEqual(sanearProy(null), { ...PROY_DEFAULTS });
    const s = sanearProy({
      seleccion: ["a", "a", 3, ""], horizonte: 99, aportMensual: "250", crecAport: 5, extraMes: 0,
      finAportAnos: null, retiroDesdeAnos: 0, tasaCons: "x", costes: "sí", vista: "real", verProductos: true,
    });
    assert.deepEqual(s.seleccion, ["a"]);
    assert.equal(s.horizonte, 50);
    assert.equal(s.aportMensual, 250);
    assert.equal(s.crecAport, 0.2);
    assert.equal(s.extraMes, 1);
    assert.equal(s.finAportAnos, null);
    assert.equal(s.retiroDesdeAnos, 0);
    assert.equal(s.tasaCons, PROY_DEFAULTS.tasaCons);
    assert.equal(s.costes, true);
    assert.equal(s.vista, "real");
    assert.equal(s.verProductos, true);
    assert.equal(sanearProy({ seleccion: [] }).seleccion, null);
    assert.equal(sanearProy({ aportMensual: null }).aportMensual, null);
  });
});

describe("proyecciones: tasa e historial", () => {

  test("mesesHistorial cuenta los meses incluidos", () => {
    assert.equal(mesesHistorial([{ fecha: "2024-11" }, { fecha: "2025-10" }]), 12);
    assert.equal(mesesHistorial([]), 0);
  });

  test("con menos de 12 meses no hay tasa", () => {
    const r = tasaProyeccion(serie("2025-01", 11, i => ({ manual: 100, valor: 110 * (i + 1) })));
    assert.equal(r.tasa, null);
    assert.equal(r.insuficiente, true);
  });

  test("la tasa se acota", () => {
    const filas = serie("2024-01", 24, i => ({ manual: 100, valor: 100 * (i + 1) }));
    assert.equal(tasaProyeccion(filas, 0.9).tasa, PROY_TASA_MAX);
    assert.equal(tasaProyeccion(filas, -0.5).tasa, PROY_TASA_MIN);
    const normal = tasaProyeccion(filas, 0.07);
    assert.equal(normal.tasa, 0.07);
    assert.equal(normal.acotada, false);
  });

  test("acotarMediaMensual usa el mismo rango anual", () => {
    cerca(Math.pow(1 + acotarMediaMensual(0.5), 12) - 1, PROY_TASA_MAX, 1e-12);
    assert.equal(acotarMediaMensual(0.005), 0.005);
  });

  test("memoMonteCarlo calcula una sola vez por clave", () => {
    let n = 0;
    const a = memoMonteCarlo("test|1", () => ({ v: ++n }));
    const b = memoMonteCarlo("test|1", () => ({ v: ++n }));
    assert.equal(a, b);
    assert.equal(n, 1);
    assert.equal(memoMonteCarlo("test|2", () => ++n), 2);
  });

  test("Monte Carlo determinista y sin volatilidad = interés compuesto", () => {
    const args = { valorInicial: 1000, aportMensual: 0, meses: 12, mediaMensual: 0.01, stdMensual: 0.05, nSims: 50 };
    assert.deepEqual(simulateMonteCarlo(args), simulateMonteCarlo(args));
    const [t] = simulateMonteCarlo({ ...args, stdMensual: 0, nSims: 1 });
    cerca(t[12], 1000 * Math.pow(1.01, 12), 1e-9);
  });
});

describe("riesgo, rachas y filtros", () => {
  test("drawdown máximo", () => {
    cerca(calcMaxDrawdown([100, 120, 90, 130].map(valor => ({ valor }))), 25);
    assert.equal(calcMaxDrawdown([{ valor: 1 }]), null);
  });

  test("volatilidad necesita 3 meses", () => {
    assert.equal(calcVolatilidad([{ rentMes: 1 }, { rentMes: 2 }]), null);
    cerca(calcVolatilidad([{ rentMes: 1 }, { rentMes: 1 }, { rentMes: 1 }]), 0);
  });

  test("racha de producto: un mes con aportación 0 o un hueco la cortan", () => {
    const ok = serie("2025-01", 4, () => ({ manual: 10 }));
    assert.equal(calcStreakProducto(ok), 4);
    assert.equal(calcStreakProducto([...ok, { fecha: "2025-05", manual: 0 }]), 0);
    assert.equal(calcStreakProducto([...ok, { fecha: "2025-07", manual: 10 }]), 1);
  });

  test("racha total: basta con que un producto aporte", () => {
    const cartera = {
      productos: [{ id: "a" }, { id: "b" }],
      entradas: {
        a: [{ fecha: "2025-01", manual: 10 }, { fecha: "2025-02", manual: 0 }],
        b: [{ fecha: "2025-02", saveback: 3 }, { fecha: "2025-03", roundup: 1 }],
      },
    };
    assert.equal(calcStreakTotal(cartera), 3);
  });

  test("filtrarFilas por periodo", () => {
    const filas = serie("2024-06", 12, () => ({}));   // jun 24 … may 25
    assert.equal(filtrarFilas(filas, "3m").length, 3);
    assert.deepEqual(filtrarFilas(filas, "ytd").map(f => f.fecha)[0], "2025-01");
    assert.equal(filtrarFilas(filas, "all").length, 12);
  });

  test("costes: TER sobre el valor y comisión por aportación de los últimos 12 meses", () => {
    const cartera = {
      productos: [{ id: "a", nombre: "A", ter: 0.2, comisionCompra: 1 }, { id: "b", nombre: "B" }],
      entradas: {
        a: serie("2024-01", 18, () => ({ manual: 100, valor: 10000 })),
        b: [{ fecha: "2025-01", manual: 100, valor: 10000 }],
      },
    };
    const r = calcCostes(cartera);
    assert.equal(r.items.length, 1);
    cerca(r.items[0].costeTer, 20);
    assert.equal(r.items[0].nAport12m, 12);
    assert.equal(r.valorCartera, 20000);
  });
});

describe("divisas", () => {
  const tipos = { USD: { "2025-01": 0.9, "2025-03": 0.8 } };

  test("tipo del mes, del último mes anterior o del primero disponible", () => {
    assert.equal(tipoCambio(tipos, "EUR", "2025-02"), 1);
    assert.equal(tipoCambio(tipos, "", "2025-02"), 1);
    assert.equal(tipoCambio(tipos, "USD", "2025-01"), 0.9);
    assert.equal(tipoCambio(tipos, "USD", "2025-02"), 0.9);
    assert.equal(tipoCambio(tipos, "USD", "2026-07"), 0.8);
    assert.equal(tipoCambio(tipos, "USD", "2024-06"), 0.9);
    assert.equal(tipoCambio(tipos, "GBP", "2025-01"), null);
  });

  test("el Total suma en euros al tipo de cada mes", () => {
    const cartera = {
      productos: [{ id: "eur" }, { id: "usd", divisa: "USD" }],
      entradas: {
        eur: [{ fecha: "2025-01", manual: 100, valor: 100 }],
        usd: [{ fecha: "2025-01", manual: 100, valor: 100 }, { fecha: "2025-03", manual: 0, valor: 110, dividendo: 10 }],
      },
      tiposCambio: tipos,
    };
    const usd = entradasEUR(cartera, cartera.productos[1]);
    assert.deepEqual(usd.map(e => e.valor), [90, 88]);
    cerca(usd[1].dividendo, 8);
    assert.equal(cartera.entradas.usd[1].valor, 110);   // no muta los datos
    const t = statsTotalCalc(cartera);
    assert.deepEqual(t.map(f => f.valor), [190, 188]);
    assert.deepEqual(divisasSinTipo(cartera), []);
    assert.deepEqual(divisasSinTipo({ ...cartera, tiposCambio: {} }), ["USD"]);
  });
});

describe("calcPendientes", () => {
  const cartera = {
    productos: [{ id: "a", nombre: "A" }, { id: "b", nombre: "B" }, { id: "n", nombre: "Nuevo" }],
    entradas: {
      a: [{ fecha: "2026-09" }, { fecha: "2026-10" }],
      b: [{ fecha: "2026-08" }, { fecha: "2026-09" }],   // se saltó octubre
      n: [{ fecha: "2026-11" }],                         // empezó este mes: nada pendiente
    },
  };
  test("mes anterior saltado, cualquier día", () => {
    assert.deepEqual(calcPendientes(cartera, "2026-11", 5), [{ mes: "2026-10", productos: [{ id: "b", nombre: "B" }] }]);
  });
  test("mes en curso solo desde el día 25", () => {
    const r = calcPendientes(cartera, "2026-11", 27);
    assert.deepEqual(r.map(x => [x.mes, x.productos.map(p => p.id)]), [["2026-10", ["b"]], ["2026-11", ["a", "b"]]]);
  });
  test("enero mira diciembre del año anterior", () => {
    const c = { productos: [{ id: "a", nombre: "A" }], entradas: { a: [{ fecha: "2025-11" }] } };
    assert.equal(calcPendientes(c, "2026-01", 3)[0].mes, "2025-12");
  });
});

describe("calcImpuestoTramos (base del ahorro 2026)", () => {
  test("tramos progresivos", () => {
    assert.equal(calcImpuestoTramos(0), 0);
    assert.equal(calcImpuestoTramos(-500), 0);
    cerca(calcImpuestoTramos(6000), 1140);
    cerca(calcImpuestoTramos(50000), 1140 + 44000 * 0.21);
    cerca(calcImpuestoTramos(350000), 1140 + 9240 + 34500 + 27000 + 15000);
  });
});

describe("parseNum", () => {
  const casos = [
    ["1.234,56", 1234.56], ["1,234.56", 1234.56], ["1234,5", 1234.5], ["7.250,5", 7250.5],
    ["1.234.567", 1234567], ["1,234,567", 1234567], ["0.125", 0.125], ["-300", -300],
    ["1 200 €", 1200], [42, 42],
  ];
  for (const [entrada, esperado] of casos) {
    test(`${JSON.stringify(entrada)} → ${esperado}`, () => assert.equal(parseNum(entrada, true), esperado));
  }

  test("miles con punto solo si se pide", () => {
    assert.equal(parseNum("12.500", true), 12500);
    assert.equal(parseNum("12.500"), 12.5);
  });

  test("texto no numérico → NaN", () => {
    assert.ok(Number.isNaN(parseNum("abc")));
    assert.ok(Number.isNaN(parseNum("")));
    assert.ok(Number.isNaN(parseNum("12x")));
  });
});

describe("oscurecerHasta (acento legible en el tema claro)", () => {
  const contraste = (hex) => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 1.05 / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] + 0.05);
  };
  for (const color of ["#FBBF24", "#60A5FA", "#34D399", "#E879F9", "#22D3EE"]) {
    test(`${color} llega a 4,5:1 sobre blanco`, () => assert.ok(contraste(oscurecerHasta(color)) >= 4.5));
  }
  test("un color ya oscuro no cambia; un valor no hex se devuelve igual", () => {
    assert.equal(oscurecerHasta("#1E3A8A"), "#1E3A8A");
    assert.equal(oscurecerHasta("var(--x)"), "var(--x)");
  });
});
