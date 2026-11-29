'use strict';
// Compite y gana · motor de reglas (prueba con dinero ficticio).
// Todo es puro: no lee red ni disco. El servidor le pasa precios y tiempos.

const CFG = {
  INSCRIPCION: 5,          // USD de prueba
  COMISION: 0.10,          // 10 %
  APALANCAMIENTO: 30,
  SALDO_FICTICIO: 1000,
  MAX_ABIERTAS: 3,        // operaciones ilimitadas por partida; máximo 3 abiertas al mismo tiempo (Rafael, 29 nov)
  PCTS: [50, 75, 100],
  DURACION_MS: 30 * 60e3,
  GAP_MS: 5 * 60e3,        // entre aperturas mientras hay una operación abierta
  REAPERTURA_MS: 10e3,     // después de cerrar, se puede volver a abrir a los 10 s (regla de Rafael, 29 nov)
  DESCONEXION_MS: 5 * 60e3,
  MAX_PARTIDAS_DIA: 100,
  MAX_SIMULTANEAS: 2,
  PREMIO_NEGATIVO: { 2: 7.5, 3: 10 },
  DEVOLUCION_NADIE: 2.5,
  ALGO_DESCUENTO: 0.5,     // 50 % de la ganancia neta
  ALGO_PCT: 50,
};

const r2 = x => Math.round(x * 100) / 100;

function pozo(n) { return r2(n * CFG.INSCRIPCION * (1 - CFG.COMISION)); }

function nuevoJugador(id, alias) {
  return { id, alias, saldo: CFG.SALDO_FICTICIO, posiciones: [], sig: 1, ops: [], ultimaApertura: null,
    ultimoCierre: null, perdio: false, algoOps: 0, desconectadoDesde: null };
}

function nuevaPartida(id, activo, jugadores, t0, cfg = CFG) {
  return { id, activo, estado: 'en_curso', t0, tFin: t0 + cfg.DURACION_MS,
    duracionMs: cfg.DURACION_MS, gapMs: cfg.GAP_MS, desconexionMs: cfg.DESCONEXION_MS,
    jugadores: jugadores.map(j => nuevoJugador(j.id, j.alias)), resultado: null };
}

function pnl(pos, precio) { return pos.qty * (precio - pos.entrada) * pos.dir; }
// Margen cruzado: todas las operaciones abiertas comparten el saldo.
function equity(j, precio) { return j.saldo + j.posiciones.reduce((a, s) => a + pnl(s, precio), 0); }
function margenUsado(j) { return j.posiciones.reduce((a, s) => a + s.margen, 0); }
// Libre = equity (con las pérdidas y ganancias abiertas al precio actual) menos el margen usado: nunca pasa de x30.
function saldoLibre(j, precio) { return r2(Math.max(0, (precio > 0 ? equity(j, precio) : j.saldo) - margenUsado(j))); }
function crecimiento(j, precio) { return (equity(j, precio) - CFG.SALDO_FICTICIO) / CFG.SALDO_FICTICIO; }

// Qué le falta a un jugador para poder abrir (texto para la pantalla) o null si puede.
function bloqueoApertura(p, j, t, precio) {
  if (p.estado !== 'en_curso') return 'La partida terminó';
  if (t >= p.tFin) return 'La partida terminó';
  if (j.perdio) return 'Tu saldo llegó a cero';
  if (j.posiciones.length >= CFG.MAX_ABIERTAS) return 'Ya tienes 3 operaciones abiertas: cierra una para abrir otra';
  if (saldoLibre(j, precio) < 1) return 'Sin saldo libre: cierra una operación';
  // Con una operación abierta: 5 min desde la última apertura. Sin operaciones abiertas: 10 s desde el último cierre.
  const espera = j.posiciones.length
    ? (j.ultimaApertura !== null ? p.gapMs - (t - j.ultimaApertura) : 0)
    : (j.ultimoCierre !== null ? CFG.REAPERTURA_MS - (t - j.ultimoCierre) : 0);
  if (espera > 0) {
    const s = Math.ceil(espera / 1000);
    return 'Espera ' + (s >= 60 ? Math.floor(s / 60) + ' min ' + String(s % 60).padStart(2, '0') + ' s' : s + ' s') + ' para abrir otra';
  }
  return null;
}

function abrir(p, jid, dir, pct, precio, t, algo = false, extra = {}) {
  const j = p.jugadores.find(x => x.id === jid);
  if (!j) return { ok: false, error: 'No estás en esta partida' };
  if (dir !== 1 && dir !== -1) return { ok: false, error: 'Dirección inválida' };
  if (!CFG.PCTS.includes(pct)) return { ok: false, error: 'Solo 50 %, 75 % o 100 % del saldo' };
  if (!(precio > 0)) return { ok: false, error: 'Sin precio en este momento' };
  const b = bloqueoApertura(p, j, t, precio);
  if (b) return { ok: false, error: b };
  // El % se aplica al saldo libre (saldo menos lo que ya usan las operaciones abiertas).
  const margen = r2(saldoLibre(j, precio) * pct / 100);
  const pos = { id: j.sig++, dir, pct, margen, qty: margen * CFG.APALANCAMIENTO / precio, entrada: precio, t, algo,
    sl: extra.sl ?? null, tp: extra.tp ?? null };
  j.posiciones.push(pos);
  j.ultimaApertura = t;
  if (algo) j.algoOps++;
  return { ok: true, pos };
}

// Cierra una operación por su id; sin id, solo si hay exactamente una abierta.
function cerrarUna(j, i, precio, t, motivo) {
  const s = j.posiciones[i], g = pnl(s, precio);
  j.posiciones.splice(i, 1);
  j.saldo = r2(j.saldo + g);
  j.ops.push({ id: s.id, dir: s.dir, pct: s.pct, entrada: s.entrada, salida: precio, pnl: r2(g), tAbre: s.t, tCierra: t, algo: s.algo, motivo });
  j.ultimoCierre = t;
}
// Saldo en cero (margen cruzado): se cierra todo y el jugador queda "Perdió". El saldo nunca baja de 0.
function liquidar(j, precio, t) {
  while (j.posiciones.length) cerrarUna(j, 0, precio, t, 'saldo_cero');
  j.saldo = 0; j.perdio = true;
}
function cerrar(p, jid, precio, t, motivo = 'manual', posId = null) {
  const j = p.jugadores.find(x => x.id === jid);
  if (!j || !j.posiciones.length) return { ok: false, error: 'No hay operación abierta' };
  const sinId = posId === null || posId === undefined;
  const i = sinId ? (j.posiciones.length === 1 ? 0 : -1) : j.posiciones.findIndex(s => s.id === Number(posId));
  if (i < 0) return { ok: false, error: sinId ? 'Elige qué operación cerrar' : 'Esa operación ya no está abierta' };
  cerrarUna(j, i, precio, t, motivo);
  const op = j.ops[j.ops.length - 1];
  if (equity(j, precio) <= 0) { if (op.motivo === 'manual') op.motivo = 'saldo_cero'; liquidar(j, precio, t); }
  return { ok: true, op };
}
function cerrarTodas(p, j, precio, t, motivo) {
  while (j.posiciones.length) cerrarUna(j, 0, precio, t, motivo);
  if (j.saldo <= 0) { j.saldo = 0; j.perdio = true; }
}

// Se llama en cada precio: saldo en cero, stop y objetivo del algoritmo.
function vigilar(p, precio, t) {
  const eventos = [];
  for (const j of p.jugadores) {
    if (!j.posiciones.length) continue;
    if (equity(j, precio) <= 0) { liquidar(j, precio, t); eventos.push([j.id, 'saldo_cero']); continue; }
    for (const s of [...j.posiciones]) {
      if (s.algo && s.sl !== null && (s.dir === 1 ? precio <= s.sl : precio >= s.sl)) { cerrar(p, j.id, precio, t, 'algo_stop', s.id); eventos.push([j.id, 'algo_stop']); }
      else if (s.algo && s.tp !== null && (s.dir === 1 ? precio >= s.tp : precio <= s.tp)) { cerrar(p, j.id, precio, t, 'algo_objetivo', s.id); eventos.push([j.id, 'algo_objetivo']); }
      if (j.perdio) break;
    }
  }
  return eventos;
}

// ---- Algoritmo de emergencia (versión de prueba, simplificada) ----
// Dirección: estructura por EMA 9/21 de velas de 1 minuto. Stop: último swing (10 velas).
// Objetivo: liquidez más cercana (máximo/mínimo de las últimas 30 velas).
function ema(vals, n) { const k = 2 / (n + 1); let e = vals[0]; for (const v of vals) e = v * k + e * (1 - k); return e; }

function señalAlgoritmo(velas1m, precio, obligado) {
  if (!velas1m || velas1m.length < 22) return null;
  const c = velas1m.map(v => v.c);
  const e9 = ema(c, 9), e21 = ema(c, 21);
  if (Math.abs(e9 - e21) < precio * 0.0001 && !obligado) return null;   // sin estructura clara no entra
  const dir = e9 >= e21 ? 1 : -1;
  const ult10 = velas1m.slice(-10), ult30 = velas1m.slice(-30);
  const swingBajo = Math.min(...ult10.map(v => v.l)), swingAlto = Math.max(...ult10.map(v => v.h));
  const liqAlta = Math.max(...ult30.map(v => v.h)), liqBaja = Math.min(...ult30.map(v => v.l));
  let sl = dir === 1 ? swingBajo : swingAlto;
  let tp = dir === 1 ? liqAlta : liqBaja;
  const riesgo = Math.abs(precio - sl), recorrido = (tp - precio) * dir;
  if (riesgo <= 0 || (dir === 1 ? sl >= precio : sl <= precio)) {
    if (!obligado) return null;
    sl = precio * (1 - 0.003 * dir);
  }
  if (recorrido <= 0 || recorrido < riesgo) {
    if (!obligado) return null;
    tp = precio + dir * Math.abs(precio - sl);   // 1:1 cuando debe operar sí o sí
  }
  return { dir, sl, tp };
}

// Turno del algoritmo para los desconectados. Devuelve las aperturas hechas.
function turnoAlgoritmo(p, precio, t, velas1m) {
  const hechas = [];
  for (const j of p.jugadores) {
    if (j.desconectadoDesde === null || t - j.desconectadoDesde < p.desconexionMs) continue;
    if (bloqueoApertura(p, j, t, precio)) continue;
    // El algoritmo es prudente: tras cerrar espera 5 min (no los 10 s de las personas) para no abrir y cerrar seguido con stops.
    if (j.ultimoCierre !== null && t - j.ultimoCierre < p.gapMs) continue;
    const restante = p.tFin - t;
    const obligado = j.ops.length + j.posiciones.length === 0 && restante <= Math.max(3 * 60e3, p.duracionMs / 10);
    const s = señalAlgoritmo(velas1m, precio, obligado);
    if (!s) continue;
    const r = abrir(p, j.id, s.dir, CFG.ALGO_PCT, precio, t, true, { sl: s.sl, tp: s.tp });
    if (r.ok) hechas.push(j.id);
  }
  return hechas;
}

// ---- Resultado ----
function terminar(p, precio, t) {
  for (const j of p.jugadores) cerrarTodas(p, j, precio, t, 'fin_partida');
  p.estado = 'terminada';
  p.resultado = resolver(p);
  return p.resultado;
}

function resolver(p) {
  const n = p.jugadores.length;
  const total = r2(n * CFG.INSCRIPCION);
  const out = { pagos: {}, ganador: null, premioBase: 0, ingresos: { comision: 0, penalidad: 0, inactividad: 0, tarifaAlgo: 0 }, caso: '', orden: [] };
  for (const j of p.jugadores) out.pagos[j.id] = 0;
  const operaron = p.jugadores.filter(j => j.ops.length > 0);
  if (operaron.length === 0) {
    for (const j of p.jugadores) out.pagos[j.id] = CFG.DEVOLUCION_NADIE;
    out.ingresos.inactividad = r2(total - n * CFG.DEVOLUCION_NADIE);
    out.caso = 'nadie_opero';
    return cuadrar(out, total);
  }
  const g = j => (j.saldo - CFG.SALDO_FICTICIO) / CFG.SALDO_FICTICIO;
  const ultimaApertura = j => j.ops.length ? j.ops[j.ops.length - 1].tAbre : Infinity;
  // Empate exacto: gana quien cerró antes; si cerraron a la vez (fin de partida), quien abrió antes.
  const orden = [...operaron].sort((a, b) => (g(b) - g(a)) || (a.ultimoCierre - b.ultimoCierre) || (ultimaApertura(a) - ultimaApertura(b)));
  out.orden = orden.map(j => ({ id: j.id, alias: j.alias, crecimiento: r2(g(j) * 100), saldo: j.saldo, perdio: j.perdio }));
  const vivos = orden.filter(j => !j.perdio);
  if (!vivos.length) {
    // Todos los que operaron llegaron a cero ("Perdió"): nadie gana. Provisional hasta que Rafael decida:
    // a quien no operó se le devuelven 2.5 USD; el resto queda para la plataforma.
    for (const j of p.jugadores) if (!j.ops.length) out.pagos[j.id] = CFG.DEVOLUCION_NADIE;
    const devuelto = p.jugadores.filter(j => !j.ops.length).length * CFG.DEVOLUCION_NADIE;
    out.ingresos.comision = r2(total - pozo(n));
    out.ingresos.penalidad = r2(pozo(n) - devuelto);
    out.caso = 'todos_perdieron';
    return cuadrar(out, total);
  }
  const gan = vivos[0];
  const todosNegativos = orden.every(j => g(j) < 0);
  let premio = pozo(n);
  out.ingresos.comision = r2(total - pozo(n));
  out.caso = operaron.length === 1 ? 'solo_uno_opero' : 'normal';
  if (todosNegativos && operaron.length > 1) {
    premio = CFG.PREMIO_NEGATIVO[n];
    out.ingresos.penalidad = r2(pozo(n) - premio);
    out.caso = 'todos_negativos';
  }
  out.premioBase = premio;
  let pago = premio;
  if (gan.algoOps > 0) {   // ganó con el algoritmo: 50 % de su ganancia neta
    pago = r2(CFG.INSCRIPCION + (premio - CFG.INSCRIPCION) * (1 - CFG.ALGO_DESCUENTO));
    out.ingresos.tarifaAlgo = r2(premio - pago);
    out.caso += '+algoritmo';
  }
  out.pagos[gan.id] = pago;
  out.ganador = gan.id;
  return cuadrar(out, total);
}

function cuadrar(out, total) {
  const pagado = Object.values(out.pagos).reduce((a, b) => a + b, 0);
  const ing = Object.values(out.ingresos).reduce((a, b) => a + b, 0);
  if (Math.abs(pagado + ing - total) > 0.001) throw new Error('Descuadre en resultado: ' + pagado + '+' + ing + '!=' + total);
  return out;
}

// ---- Oro solo con su mercado abierto (hora de Nueva York) ----
function oroAbierto(t) {
  const d = new Date(t);
  const ny = new Date(d.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const dia = ny.getDay(), h = ny.getHours() + ny.getMinutes() / 60;
  if (dia === 6) return false;
  if (dia === 0) return h >= 18;
  if (dia === 5) return h < 17;
  return !(h >= 17 && h < 18);   // pausa diaria
}

// ---- Contabilidad por partida doble ----
// Cuentas: activo:billetera_prueba · pasivo:custodia:<id> · pasivo:en_juego:<partida>
// ingreso:<tipo> · cada asiento de ingreso lleva origen nacional/internacional por jugador.
function asiento(libro, t, concepto, lineas, meta = {}) {
  const d = r2(lineas.reduce((a, l) => a + (l.debe || 0), 0)), c = r2(lineas.reduce((a, l) => a + (l.haber || 0), 0));
  if (Math.abs(d - c) > 0.001) throw new Error('Asiento descuadrado: ' + concepto);
  const a = { n: libro.length + 1, t, concepto, lineas, ...meta };
  libro.push(a);
  return a;
}

function origenDe(pais) { return pais === 'BOT' ? 'bots' : pais === 'CO' ? 'nacional' : 'internacional'; }

// Reparte el ingreso de una partida entre sus jugadores por partes iguales (cada uno puso 5 USD).
function asientosResultado(libro, t, p, res, paisDe) {
  const lineas = [{ cuenta: 'pasivo:en_juego:' + p.id, debe: r2(p.jugadores.length * CFG.INSCRIPCION) }];
  for (const [id, m] of Object.entries(res.pagos)) if (m > 0) lineas.push({ cuenta: 'pasivo:custodia:' + id, haber: m });
  const n = p.jugadores.length;
  for (const [tipo, m] of Object.entries(res.ingresos)) {
    if (!(m > 0)) continue;
    let resto = m;
    p.jugadores.forEach((j, i) => {
      const parte = i === n - 1 ? r2(resto) : r2(m / n);
      resto = r2(resto - parte);
      lineas.push({ cuenta: 'ingreso:' + tipo, haber: parte, usuario: j.id, pais: paisDe(j.id), origen: origenDe(paisDe(j.id)) });
    });
  }
  return asiento(libro, t, 'Resultado partida ' + p.id, lineas, { partida: p.id });
}

function reporteIngresos(libro, desde = 0, hasta = Infinity) {
  const r = { nacional: {}, internacional: {}, bots: {}, porPais: {}, porUsuario: {}, total: 0, totalPersonas: 0 };
  for (const a of libro) {
    if (a.t < desde || a.t >= hasta) continue;
    for (const l of a.lineas) {
      if (!l.cuenta.startsWith('ingreso:') || !l.haber) continue;
      const tipo = l.cuenta.slice(8);
      r[l.origen][tipo] = r2((r[l.origen][tipo] || 0) + l.haber);
      r.porPais[l.pais] = r2((r.porPais[l.pais] || 0) + l.haber);
      r.porUsuario[l.usuario] = r2((r.porUsuario[l.usuario] || 0) + l.haber);
      r.total = r2(r.total + l.haber);
      if (l.origen !== 'bots') r.totalPersonas = r2(r.totalPersonas + l.haber);
    }
  }
  return r;
}

function saldosCuentas(libro) {
  const s = {};
  for (const a of libro) for (const l of a.lineas) s[l.cuenta] = r2((s[l.cuenta] || 0) + (l.debe || 0) - (l.haber || 0));
  return s;
}

module.exports = { CFG, r2, pozo, nuevaPartida, nuevoJugador, pnl, equity, saldoLibre, crecimiento, bloqueoApertura, abrir, cerrar,
  vigilar, señalAlgoritmo, turnoAlgoritmo, terminar, resolver, oroAbierto, asiento, asientosResultado, reporteIngresos,
  saldosCuentas, origenDe };
