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

  // Plan a mercado del motor sin IA (sin fundamental): LONG/SHORT, entrada, stop, objetivos y zona de retiro parcial.
  // BTC y oro por la misma ruta. Los niveles se trasladan al precio de la partida (Coinbase/PAXG) con la diferencia
  // entre la entrada del plan (precio del analizador en ese instante) y el precio de la partida en ese mismo instante.
  async function consultar(activo, precio) {
    if (!fetchFn || !apiKey || !url) return null;
    const ruta = '/analisis/' + (activo === 'BTC' ? 'BTC' : 'XAUUSD') + '?tipo=mercado&fundamental=0';
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 70e3);
    try {
      A.consultas++;
      const r = await fetchFn(url + ruta, { headers: { 'X-API-Key': apiKey, 'X-Usuario': 'bot-compite' }, signal: ctl.signal });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
      const plan = (j.datos || {}).plan || {};
      if (!(plan.entrada > 0) || !(plan.sl > 0)) throw new Error('plan sin entrada');
      const dir = plan.sl < plan.entrada ? 1 : -1;
      const pr = plan.prob_tp_antes_que_sl_pct ? plan.prob_tp_antes_que_sl_pct / 100 : 0.55;
      const ref = (j.datos || {}).precio_actual > 0 ? j.datos.precio_actual : plan.entrada;   // precio del analizador en ese instante
      const dif = precio > 0 ? precio - ref : 0;
      const dec = activo === 'BTC' ? 1 : 2;
      const mover = x => x > 0 ? +(x + dif).toFixed(dec) : null;
      const objetivos = (Array.isArray(plan.objetivos) ? plan.objetivos : []).filter(o => o && o.precio > 0).slice(0, 4)
        .map((o, k) => ({ etiqueta: String(o.etiqueta || ('TP' + (k + 1))).slice(0, 8), precio: mover(o.precio), rr: o.rr ?? null }));
      const ase = plan.aseguramiento && plan.aseguramiento.precio > 0 ? { precio: mover(plan.aseguramiento.precio), porcentaje: plan.aseguramiento.porcentaje ?? null } : null;
      return { p: dir === 1 ? pr : 1 - pr, fuente: 'analizador', detalle: { tipo: 'plan', lado: dir === 1 ? 'LONG' : 'SHORT', entrada: mover(plan.entrada), sl: mover(plan.sl),
        objetivos, aseguramiento: ase, probObjetivoPct: plan.prob_tp_antes_que_sl_pct ?? null, rr: plan.rr ?? null, ajuste: +dif.toFixed(dec) } };
    } catch (e) { A.errores++; log('Analizador no respondió (' + e.message + '), uso respaldo'); return null; }
    finally { clearTimeout(to); }
  }

  function respaldo(velas1m, precio) {
    const s = R.señalAlgoritmo(velas1m, precio, true);
    const p = s ? (s.dir === 1 ? 0.56 : 0.44) : 0.5;
    if (!s) return { p, fuente: 'respaldo', detalle: { tipo: 'respaldo', lado: null } };
    return { p, fuente: 'respaldo', detalle: { tipo: 'respaldo', lado: s.dir === 1 ? 'LONG' : 'SHORT', entrada: +precio.toFixed(2), sl: +s.sl.toFixed(2), objetivos: [{ etiqueta: 'TP1', precio: +s.tp.toFixed(2), rr: null }] } };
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
