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

function crearBots({ S, cfg, ahora, log, registrarBot, recargar, lector, cantidad = 6 }) {
  S.bots = S.bots || { lista: [], generacion: 1, partidasDesdeEvolucion: 0, historial: [] };
  const B = S.bots;
  // Crear los bots que falten (sus cuentas son usuarios marcados como bot, país BOT).
  while (B.lista.length < cantidad) {
    const nombre = 'bot_' + NOMBRES[B.lista.length % NOMBRES.length] + (B.lista.length >= NOMBRES.length ? B.lista.length : '');
    const id = registrarBot(nombre);
    B.lista.push({ id, alias: nombre, genoma: genomaAzar(), gen: 1, partidas: 0, ganadas: 0, sumaCrec: 0, recientes: [] });
  }
  const esBot = id => B.lista.some(b => b.id === id);
  const botDe = id => B.lista.find(b => b.id === id);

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
      const lec = lector ? lector.lectura(p.activo, t, precio, velas1m) : { p: 0.5 };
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
    return { generacion: B.generacion,
      bots: B.lista.map(b => ({ alias: b.alias, gen: b.gen, partidas: b.partidas, ganadas: b.ganadas, crecimientoMedio: b.partidas ? +(b.sumaCrec / b.partidas).toFixed(2) : 0, netoMedioUSD: Number.isFinite(aptitud(b)) ? +aptitud(b).toFixed(2) : null, genoma: b.genoma })),
      cambios: B.historial.slice(-10) };
  }
  return { esBot, turno, aprender, libres, mantenerSaldo, resumen, lista: B.lista, _pHumanos: pHumanos };
}

module.exports = { crearBots, genomaAzar, mutar };
