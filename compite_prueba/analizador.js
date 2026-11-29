'use strict';
// Lectura del analizador sin IA del droplet, compartida por jugadores y bots.
// Una consulta por bloque de 30 min por activo: todos ven lo mismo, el analizador no se carga
// y su memoria recibe como máximo 1 registro por bloque y activo (marcado X-Usuario: bot-compite).
const R = require('./reglas');

const BLOQUE_MS = 30 * 60e3;
const bloqueDe = t => Math.floor(t / BLOQUE_MS);

function crearLector({ S, url, apiKey, fetchFn = (typeof fetch === 'function' ? fetch : null), log = () => {} }) {
  S.analizador = S.analizador || (S.bots && S.bots.analizador ? { ...S.bots.analizador, pendientes: S.bots.pendientes || [] } : null)
    || { consultas: 0, errores: 0, aciertos: 0, total: 0, ultimaFuente: null, pendientes: [] };
  const A = S.analizador; A.pendientes = A.pendientes || [];
  const cache = {}, enVuelo = {};

  async function consultar(activo, precio) {
    if (!fetchFn || !apiKey || !url) return null;
    const ruta = activo === 'BTC' ? '/prediccion/BTC?minutos=30' : '/analisis/XAUUSD?tipo=mercado&fundamental=0';
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 70e3);
    try {
      A.consultas++;
      const r = await fetchFn(url + ruta, { headers: { 'X-API-Key': apiKey, 'X-Usuario': 'bot-compite' }, signal: ctl.signal });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
      const d = j.datos;
      if (activo === 'BTC') {
        const p = (d.prob_arriba_pct ?? 50) / 100;
        return { p, fuente: 'analizador', detalle: { tipo: 'prediccion', direccion: p >= 0.5 ? 'ARRIBA' : 'ABAJO', probabilidadPct: +(Math.max(p, 1 - p) * 100).toFixed(1),
          conviccion: d.conviccion || null, venceUtc: d.vence_utc || null, referencia: d.referencia || d.precio_actual || null } };
      }
      const plan = d.plan || {};
      if (!(plan.entrada > 0) || !(plan.sl > 0)) throw new Error('plan sin entrada');
      const dir = plan.sl < plan.entrada ? 1 : -1;
      const pr = plan.prob_tp_antes_que_sl_pct ? plan.prob_tp_antes_que_sl_pct / 100 : 0.55;
      const tp = Array.isArray(plan.objetivos) && plan.objetivos[0] ? plan.objetivos[0].precio : null;
      // El plan es del oro al contado (XAUUSD) con entrada al precio de ese momento; la partida se juega con PAXG.
      // Se trasladan los niveles por la diferencia PAXG − XAUUSD de ese instante.
      const dif = precio > 0 ? precio - plan.entrada : 0;
      const mover = x => x > 0 ? +(x + dif).toFixed(2) : null;
      return { p: dir === 1 ? pr : 1 - pr, fuente: 'analizador', detalle: { tipo: 'plan', direccion: dir === 1 ? 'COMPRA' : 'VENTA', entrada: mover(plan.entrada), sl: mover(plan.sl), tp: mover(tp),
        ajusteContado: +dif.toFixed(2),
        probObjetivoPct: plan.prob_tp_antes_que_sl_pct ?? null, rr: plan.rr ?? null } };
    } catch (e) { A.errores++; log('Analizador no respondió (' + e.message + '), uso respaldo'); return null; }
    finally { clearTimeout(to); }
  }

  function respaldo(velas1m, precio) {
    const s = R.señalAlgoritmo(velas1m, precio, true);
    const p = s ? (s.dir === 1 ? 0.56 : 0.44) : 0.5;
    return { p, fuente: 'respaldo', detalle: { tipo: 'respaldo', direccion: p > 0.5 ? 'ARRIBA' : p < 0.5 ? 'ABAJO' : 'SIN DIRECCIÓN' } };
  }

  // Devuelve la lectura vigente del bloque; si aún no hay, pide una (sin repetir) y mientras tanto da el respaldo.
  function lectura(activo, t, precio, velas1m) {
    const bl = bloqueDe(t), c = cache[activo];
    if (!fetchFn || !apiKey || !url) return { ...respaldo(velas1m, precio), t, bloque: bl, proximaMs: (bl + 1) * BLOQUE_MS - t, sinAnalizador: true };
    if ((!c || c.bloque !== bl) && !enVuelo[activo]) {
      enVuelo[activo] = true;
      consultar(activo, precio).then(x => {
        if (x) {
          cache[activo] = { ...x, bloque: bl, t }; A.ultimaFuente = 'analizador';
          A.pendientes.push({ activo, tMedir: t + BLOQUE_MS, dir: x.p >= 0.5 ? 1 : -1, ref: precio });
        } else { cache[activo] = { bloque: bl, fallo: true, t }; A.ultimaFuente = 'respaldo'; }   // no se reintenta en el bloque
      }).finally(() => { enVuelo[activo] = false; });
    }
    const c2 = cache[activo];
    const base = c2 && c2.bloque === bl && !c2.fallo ? c2 : { ...respaldo(velas1m, precio), t, pendiente: !!enVuelo[activo] };
    return { ...base, bloque: bl, proximaMs: (bl + 1) * BLOQUE_MS - t };
  }

  // 30 min después de cada lectura se mide si acertó la dirección (aparece en el panel).
  function medirAciertos(t, precioDe) {
    A.pendientes = A.pendientes.filter(x => {
      if (!(x.tMedir <= t)) return true;
      const pr = precioDe(x.activo); if (!pr) return true;
      A.total++; if ((pr - x.ref) * x.dir > 0) A.aciertos++;
      return false;
    });
  }
  function resumen() { return { ...A, pendientes: A.pendientes.length, aciertoPct: A.total ? +(A.aciertos / A.total * 100).toFixed(1) : null, fuenteActual: A.ultimaFuente }; }
  return { lectura, medirAciertos, resumen };
}

module.exports = { crearLector, BLOQUE_MS };
