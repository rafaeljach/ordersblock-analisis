'use strict';
// Bots de Compite y gana (prueba). Juegan con el analizador sin IA del droplet, compiten entre ellos,
// juegan con los probadores que esperan solos y aprenden de todas las partidas (incluidas las de personas).
const R = require('./reglas');

const NOMBRES = ['Halcon', 'Lince', 'Condor', 'Jaguar', 'Puma', 'Orca', 'Zorro', 'Aguila', 'Tigre', 'Cobra', 'Lobo', 'Toro'];
const azar = (a, b) => a + Math.random() * (b - a);
const elegir = arr => arr[Math.floor(Math.random() * arr.length)];
const lim = (x, a, b) => Math.max(a, Math.min(b, x));

// Genoma: cómo usa cada bot la lectura del analizador.
function genomaAzar() {
  return { umbral: Math.round(azar(51, 62)), pct: elegir([50, 75, 100]), tp: +azar(0.1, 0.6).toFixed(2), sl: +azar(0.1, 0.5).toFixed(2),
    espera: +azar(0, 0.4).toFixed(2), pesoHumanos: Math.random() < 0.5 ? 0 : +azar(0.1, 0.5).toFixed(2), contra: Math.random() < 0.1 };
}
function mutar(g) {
  const n = { ...g };
  n.umbral = Math.round(lim(n.umbral + azar(-3, 3), 50, 70));
  n.tp = +lim(n.tp * azar(0.8, 1.25), 0.05, 1.5).toFixed(2);
  n.sl = +lim(n.sl * azar(0.8, 1.25), 0.05, 1.2).toFixed(2);
  n.espera = +lim(n.espera + azar(-0.1, 0.1), 0, 0.6).toFixed(2);
  n.pesoHumanos = +lim(n.pesoHumanos + azar(-0.1, 0.1), 0, 0.6).toFixed(2);
  if (Math.random() < 0.2) n.pct = elegir([50, 75, 100]);
  if (Math.random() < 0.05) n.contra = !n.contra;
  return n;
}

function crearBots({ S, cfg, ahora, log, registrarBot, recargar, analizadorUrl, apiKey, fetchFn = (typeof fetch === 'function' ? fetch : null), cantidad = 6 }) {
  S.bots = S.bots || { lista: [], generacion: 1, partidasDesdeEvolucion: 0, historial: [], analizador: { consultas: 0, errores: 0, aciertos: 0, total: 0, ultimaFuente: null }, pendientes: [] };
  const B = S.bots;
  // Crear los bots que falten (sus cuentas son usuarios marcados como bot, país BOT).
  while (B.lista.length < cantidad) {
    const nombre = 'bot_' + NOMBRES[B.lista.length % NOMBRES.length] + (B.lista.length >= NOMBRES.length ? B.lista.length : '');
    const id = registrarBot(nombre);
    B.lista.push({ id, alias: nombre, genoma: genomaAzar(), gen: 1, partidas: 0, ganadas: 0, sumaCrec: 0, recientes: [] });
  }
  const esBot = id => B.lista.some(b => b.id === id);
  const botDe = id => B.lista.find(b => b.id === id);

  // ---- Lectura del analizador: una consulta por bloque de 30 min por activo (compartida por todos los bots) ----
  const cache = {};          // activo -> {bloque, dir, p, fuente, ref, t}
  const enVuelo = {};
  function bloqueDe(t) { return Math.floor(t / (30 * 60e3)); }
  async function consultar(activo, t) {
    if (!fetchFn || !apiKey || !analizadorUrl) return null;
    const ruta = activo === 'BTC' ? '/prediccion/BTC?minutos=30' : '/analisis/XAUUSD?tipo=mercado&fundamental=0';
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 70e3);
    try {
      B.analizador.consultas++;
      const r = await fetchFn(analizadorUrl + ruta, { headers: { 'X-API-Key': apiKey, 'X-Usuario': 'bot-compite' }, signal: ctl.signal });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
      const d = j.datos;
      if (activo === 'BTC') return { p: (d.prob_arriba_pct || 50) / 100, ref: d.referencia || d.precio_actual, conviccion: d.conviccion, fuente: 'analizador' };
      const plan = d.plan || {};
      if (!(plan.entrada > 0) || !(plan.sl > 0)) throw new Error('plan sin entrada');
      const dir = plan.sl < plan.entrada ? 1 : -1;
      const pr = plan.prob_tp_antes_que_sl_pct ? plan.prob_tp_antes_que_sl_pct / 100 : 0.55;
      return { p: dir === 1 ? pr : 1 - pr, ref: plan.entrada, fuente: 'analizador' };
    } catch (e) { B.analizador.errores++; log('Bots: analizador no respondió (' + e.message + '), uso respaldo'); return null; }
    finally { clearTimeout(to); }
  }
  function lectura(activo, t, precio, velas1m) {
    const bl = bloqueDe(t), c = cache[activo];
    if ((!c || c.bloque !== bl) && !enVuelo[activo]) {
      enVuelo[activo] = true;
      consultar(activo, t).then(x => {
        if (x) {
          cache[activo] = { ...x, bloque: bl, t }; B.analizador.ultimaFuente = 'analizador';
          // Se mide 30 min después de la lectura, contra el precio de ese momento (no contra la entrada del plan).
          B.pendientes.push({ activo, tMedir: t + 30 * 60e3, dir: x.p >= 0.5 ? 1 : -1, ref: precio });
        } else cache[activo] = { bloque: bl, fallo: true, t };   // no se reintenta en el bloque (cuida la carga)
      }).finally(() => { enVuelo[activo] = false; });
    }
    const c2 = cache[activo];
    // Si el analizador falló en este bloque, el respaldo se recalcula con las velas de ahora.
    return c2 && c2.bloque === bl && !c2.fallo ? c2 : respaldoCache(activo, bl, velas1m, precio, t);
  }
  function respaldo(velas1m, precio) {
    const s = R.señalAlgoritmo(velas1m, precio, true);
    B.analizador.ultimaFuente = 'respaldo';
    return { p: s ? (s.dir === 1 ? 0.56 : 0.44) : 0.5, fuente: 'respaldo' };
  }
  function respaldoCache(activo, bl, velas1m, precio, t) { return { bloque: bl, ...respaldo(velas1m, precio), t }; }
  // Al pasar el bloque se mide si el analizador acertó la dirección (aprendizaje visible en el panel).
  function medirAciertos(t, precioDe) {
    B.pendientes = B.pendientes.filter(x => {
      if (!(x.tMedir <= t)) return true;
      const pr = precioDe(x.activo); if (!pr) return true;
      B.analizador.total++; if ((pr - x.ref) * x.dir > 0) B.analizador.aciertos++;
      return false;
    });
  }

  // ---- Lo que hacen las personas que ganan (últimos 15 min) ----
  // Se registran al TERMINAR cada partida (una vez por operación) y nunca se usan las de los rivales
  // de la partida en curso: el bot no puede copiar a quien tiene enfrente.
  const humanos = [];   // {activo, t, dir, id}
  function registrarHumanos(p, t) {
    for (const j of p.jugadores) if (!esBot(j.id)) for (const o of j.ops) if (o.pnl > 0) humanos.push({ activo: p.activo, t: o.tCierra, dir: o.dir, id: j.id });
    humanos.sort((a, b) => a.t - b.t);
    while (humanos.length && humanos[0].t < t - 15 * 60e3) humanos.shift();
  }
  function pHumanos(activo, t, rivales) {
    const v = humanos.filter(h => h.activo === activo && h.t > t - 15 * 60e3 && !rivales.includes(h.id));
    if (!v.length) return 0.5;
    return 0.5 + 0.25 * v.reduce((a, h) => a + h.dir, 0) / v.length;
  }

  // ---- Turno de cada bot dentro de una partida ----
  function turno(p, t, precio, velas1m) {
    const rivales = p.jugadores.map(x => x.id);
    for (const j of p.jugadores) {
      const b = botDe(j.id); if (!b) continue;
      j.desconectadoDesde = null;      // un bot nunca está desconectado: no lo reemplaza el algoritmo
      const g = b.genoma;
      // Gestión: cerrar por objetivo o stop de su genoma
      for (const s of [...j.posiciones]) {
        const mov = (precio - s.entrada) / s.entrada * 100 * s.dir;
        if (mov >= g.tp || mov <= -g.sl) R.cerrar(p, j.id, precio, t, 'manual', s.id);
      }
      if (j.perdio || R.bloqueoApertura(p, j, t, precio)) continue;
      const transcurrido = (t - p.t0) / p.duracionMs, restante = p.tFin - t;
      const obligado = j.ops.length + j.posiciones.length === 0 && restante <= Math.max(2 * 60e3, p.duracionMs / 15);
      if (transcurrido < g.espera && !obligado) continue;
      const lec = lectura(p.activo, t, precio, velas1m);
      let pa = (1 - g.pesoHumanos) * lec.p + g.pesoHumanos * pHumanos(p.activo, t, rivales);
      let dir = pa >= 0.5 ? 1 : -1; const conf = Math.max(pa, 1 - pa) * 100;
      if (g.contra) dir = -dir;
      if (conf >= g.umbral || obligado) R.abrir(p, j.id, dir, obligado ? 50 : g.pct, precio, t, false);
    }
  }

  // ---- Aprendizaje al terminar cada partida ----
  function aprender(p, res) {
    registrarHumanos(p, ahora());
    let hubo = false;
    for (const j of p.jugadores) {
      const b = botDe(j.id); if (!b) continue;
      hubo = true;
      const crec = (j.saldo - R.CFG.SALDO_FICTICIO) / R.CFG.SALDO_FICTICIO * 100;
      const neto = (res.pagos[j.id] || 0) - R.CFG.INSCRIPCION;   // lo que de verdad gana o pierde por partida
      b.partidas++; if (res.ganador === j.id) b.ganadas++;
      b.sumaCrec += crec; b.recientes.push(neto); if (b.recientes.length > 20) b.recientes.shift();
    }
    if (!hubo) return;
    B.partidasDesdeEvolucion++;
    if (B.partidasDesdeEvolucion >= 12) evolucionar();
  }
  const aptitud = b => b.recientes.length ? b.recientes.reduce((a, x) => a + x, 0) / b.recientes.length : -Infinity;
  function evolucionar() {
    const listos = B.lista.filter(b => b.recientes.length >= 5).sort((a, b) => aptitud(b) - aptitud(a));
    if (listos.length < 2) return;            // aún no hay datos suficientes: se vuelve a intentar en la próxima partida
    B.partidasDesdeEvolucion = 0;
    const mejor = listos[0], peor = listos[listos.length - 1];
    if (aptitud(mejor) <= aptitud(peor)) return;
    const antes = { ...peor.genoma };
    peor.genoma = mutar(mejor.genoma); peor.gen = mejor.gen + 1; peor.recientes = [];
    B.generacion = Math.max(B.generacion, peor.gen);
    B.historial.push({ t: ahora(), reemplazado: peor.alias, copiaDe: mejor.alias, aptitudMejor: +aptitud(mejor).toFixed(2), antes, despues: peor.genoma });
    if (B.historial.length > 200) B.historial.shift();
    log('Bots: ' + peor.alias + ' aprende de ' + mejor.alias + ' (generación ' + peor.gen + ')');
  }

  // ---- Emparejamiento y saldo ----
  function libres(activasDe, max) { return B.lista.filter(b => activasDe(b.id).length < max); }
  function mantenerSaldo(u) { if (u.saldo < 20) recargar(u, 100, 'Recarga de bots (entrenamiento)'); }
  function resumen() {
    const a = B.analizador;
    return { generacion: B.generacion, analizador: { ...a, aciertoPct: a.total ? +(a.aciertos / a.total * 100).toFixed(1) : null, fuenteActual: a.ultimaFuente },
      bots: B.lista.map(b => ({ alias: b.alias, gen: b.gen, partidas: b.partidas, ganadas: b.ganadas, crecimientoMedio: b.partidas ? +(b.sumaCrec / b.partidas).toFixed(2) : 0, netoMedioUSD: Number.isFinite(aptitud(b)) ? +aptitud(b).toFixed(2) : null, genoma: b.genoma })),
      cambios: B.historial.slice(-10) };
  }
  return { esBot, turno, aprender, medirAciertos, libres, mantenerSaldo, resumen, lista: B.lista, _pHumanos: pHumanos };
}

module.exports = { crearBots, genomaAzar, mutar };
