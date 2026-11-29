'use strict';
const R = require('../reglas');
let ok = 0, mal = 0;
function eq(nombre, a, b) { const s = JSON.stringify(a) === JSON.stringify(b); if (s) ok++; else { mal++; console.log('FALLA ' + nombre + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); } }
const T0 = 1_800_000_000_000, MIN = 60e3;
function partida(n) { return R.nuevaPartida('p1', 'BTC', Array.from({ length: n }, (_, i) => ({ id: 'j' + (i + 1), alias: 'J' + (i + 1) })), T0); }
// opera: abre en t con precio p0 y cierra en t2 con p1
function op(p, id, dir, pct, p0, p1, t, t2) { const a = R.abrir(p, id, dir, pct, p0, t); if (!a.ok) throw new Error(a.error); return R.cerrar(p, id, p1, t2); }

// Pozos
eq('pozo 2', R.pozo(2), 9); eq('pozo 3', R.pozo(3), 13.5);

// 2 jugadores, uno gana en positivo
{ const p = partida(2); op(p, 'j1', 1, 50, 100, 101, T0 + MIN, T0 + 2 * MIN); op(p, 'j2', -1, 50, 100, 101, T0 + MIN, T0 + 2 * MIN);
  const r = R.terminar(p, 101, T0 + 30 * MIN); eq('2 normal ganador', r.ganador, 'j1'); eq('2 normal premio', r.pagos, { j1: 9, j2: 0 }); eq('2 normal comision', r.ingresos.comision, 1); }

// Crecimiento con apalancamiento x30: 50 % de 1000 = 500 de margen, 15.000 nocional, +1 % = +150
{ const p = partida(2); R.abrir(p, 'j1', 1, 50, 100, T0); eq('equity +1%', R.r2(R.equity(p.jugadores[0], 101)), 1150); }

// Los dos en negativo: 7.5 al que perdió menos
{ const p = partida(2); op(p, 'j1', 1, 50, 100, 99.9, T0, T0 + MIN); op(p, 'j2', 1, 100, 100, 99.5, T0, T0 + MIN);
  const r = R.terminar(p, 99, T0 + 30 * MIN); eq('2 negativos ganador', r.ganador, 'j1'); eq('2 negativos pagos', r.pagos, { j1: 7.5, j2: 0 });
  eq('2 negativos ingresos', r.ingresos, { comision: 1, penalidad: 1.5, inactividad: 0, tarifaAlgo: 0 }); eq('caso', r.caso, 'todos_negativos'); }

// Solo uno opera (aunque pierda): gana el que operó
{ const p = partida(2); op(p, 'j2', 1, 50, 100, 99, T0, T0 + MIN); const r = R.terminar(p, 99, T0 + 30 * MIN);
  eq('solo uno ganador', r.ganador, 'j2'); eq('solo uno pago', r.pagos.j2, 9); }

// Nadie opera: 2.5 a cada uno
{ const p = partida(2); const r = R.terminar(p, 100, T0 + 30 * MIN); eq('nadie 2', r.pagos, { j1: 2.5, j2: 2.5 }); eq('inactividad 2', r.ingresos.inactividad, 5); }
{ const p = partida(3); const r = R.terminar(p, 100, T0 + 30 * MIN); eq('nadie 3', r.pagos, { j1: 2.5, j2: 2.5, j3: 2.5 }); eq('inactividad 3', r.ingresos.inactividad, 7.5); }

// 3 jugadores: ganador 13.5; uno no opera y queda fuera
{ const p = partida(3); op(p, 'j1', 1, 50, 100, 100.2, T0, T0 + MIN); op(p, 'j2', 1, 50, 100, 100.5, T0, T0 + MIN);
  const r = R.terminar(p, 100, T0 + 30 * MIN); eq('3 ganador', r.ganador, 'j2'); eq('3 pagos', r.pagos, { j1: 0, j2: 13.5, j3: 0 }); eq('3 comision', r.ingresos.comision, 1.5);
  eq('3 fuera', r.orden.map(o => o.id), ['j2', 'j1']); }
// 3 en negativo: 10 al que perdió menos
{ const p = partida(3); op(p, 'j1', 1, 50, 100, 99.8, T0, T0 + MIN); op(p, 'j2', 1, 50, 100, 99.9, T0, T0 + MIN); op(p, 'j3', 1, 50, 100, 99.5, T0, T0 + MIN);
  const r = R.terminar(p, 100, T0 + 30 * MIN); eq('3 neg ganador', r.ganador, 'j2'); eq('3 neg pago', r.pagos.j2, 10); eq('3 neg penalidad', r.ingresos.penalidad, 3.5); }

// Empate exacto: gana quien cerró antes su última operación
{ const p = partida(2); op(p, 'j1', 1, 50, 100, 101, T0, T0 + 5 * MIN); op(p, 'j2', 1, 50, 100, 101, T0, T0 + 3 * MIN);
  const r = R.terminar(p, 101, T0 + 30 * MIN); eq('empate', r.ganador, 'j2'); }

// Saldo en cero: se cierra solo y queda "Perdió"
{ const p = partida(2); R.abrir(p, 'j1', 1, 100, 100, T0); const ev = R.vigilar(p, 96.6, T0 + MIN);
  eq('saldo cero evento', ev, [['j1', 'saldo_cero']]); eq('saldo cero', p.jugadores[0].saldo, 0); eq('perdio', p.jugadores[0].perdio, true);
  eq('no puede abrir', R.bloqueoApertura(p, p.jugadores[0], T0 + 10 * MIN), 'Tu saldo llegó a cero'); }
// No baja de cero aunque el precio salte
{ const p = partida(2); R.abrir(p, 'j1', 1, 100, 100, T0); R.cerrar(p, 'j1', 50, T0 + MIN); eq('piso cero', p.jugadores[0].saldo, 0); }

// Saldo en cero no puede ganar (hallazgo del supervisor)
{ const p = partida(2); R.abrir(p, 'j1', 1, 100, 100, T0); R.vigilar(p, 96, T0 + MIN);
  const r = R.terminar(p, 100, T0 + 30 * MIN); eq('cero solo uno no gana', r.ganador, null); eq('cero caso', r.caso, 'todos_perdieron'); eq('cero devuelve al que no operó', r.pagos, { j1: 0, j2: 2.5 }); }
{ const p = partida(2); R.abrir(p, 'j1', 1, 100, 100, T0); R.abrir(p, 'j2', -1, 100, 100, T0 + 1); R.vigilar(p, 96, T0 + MIN); R.vigilar(p, 104, T0 + 2 * MIN);
  const r = R.terminar(p, 100, T0 + 30 * MIN); eq('ambos en cero nadie gana', r.ganador, null); eq('ambos en cero pagos', r.pagos, { j1: 0, j2: 0 }); }
{ const p = partida(3); R.abrir(p, 'j1', 1, 100, 100, T0); R.vigilar(p, 96, T0 + MIN); op(p, 'j2', 1, 50, 100, 99.9, T0, T0 + MIN);
  const r = R.terminar(p, 100, T0 + 30 * MIN); eq('vivo negativo gana a uno en cero', [r.ganador, r.pagos.j2], ['j2', 10]); }
// Empate al cierre de partida: gana quien abrió antes
{ const p = partida(2); R.abrir(p, 'j2', 1, 50, 100, T0 + 2 * MIN); R.abrir(p, 'j1', 1, 50, 100, T0 + 3 * MIN);
  const r = R.terminar(p, 101, T0 + 30 * MIN); eq('empate fin: abrió antes', r.ganador, 'j2'); }

// Límites: operaciones ilimitadas; hasta 3 abiertas al mismo tiempo; 5 min entre aperturas con una abierta; solo 50/75/100 del saldo libre
{ const p = partida(2), j = p.jugadores[0];
  eq('pct 25', R.abrir(p, 'j1', 1, 25, 100, T0).error, 'Solo 50 %, 75 % o 100 % del saldo');
  eq('1ra', R.abrir(p, 'j1', 1, 50, 100, T0).ok, true); eq('margen 1ra', j.posiciones[0].margen, 500);
  eq('gap', R.abrir(p, 'j1', 1, 50, 100, T0 + 4 * MIN).ok, false);
  eq('2da a la vez', R.abrir(p, 'j1', -1, 50, 100, T0 + 5 * MIN).ok, true); eq('margen 2da = 50 % del libre', j.posiciones[1].margen, 250);
  eq('3ra a la vez', R.abrir(p, 'j1', 1, 100, 100, T0 + 10 * MIN).ok, true); eq('margen 3ra', j.posiciones[2].margen, 250);
  eq('3 abiertas', j.posiciones.length, 3);
  eq('4ta abierta no', R.abrir(p, 'j1', 1, 50, 100, T0 + 16 * MIN).error, 'Ya tienes 3 operaciones abiertas: cierra una para abrir otra');
  eq('cerrar sin id con varias', R.cerrar(p, 'j1', 100, T0 + 17 * MIN).error, 'Elige qué operación cerrar');
  eq('cerrar por id', R.cerrar(p, 'j1', 100, T0 + 17 * MIN, 'manual', 3).ok, true);
  eq('cerrar id ya cerrado', R.cerrar(p, 'j1', 100, T0 + 17 * MIN, 'manual', 3).error, 'Esa operación ya no está abierta');
  eq('al cerrar una, se puede abrir otra (ilimitadas)', R.abrir(p, 'j1', 1, 50, 100, T0 + 17 * MIN).ok, true);
  R.cerrar(p, 'j1', 100, T0 + 18 * MIN, 'manual', 1); R.cerrar(p, 'j1', 100, T0 + 18 * MIN, 'manual', 2); R.cerrar(p, 'j1', 100, T0 + 18 * MIN, 'manual', 4);
  let n = 0; for (let k = 0; k < 6; k++) { const tt = T0 + 19 * MIN + k * 20e3; if (R.abrir(p, 'j1', 1, 50, 100, tt).ok) { n++; R.cerrar(p, 'j1', 100, tt + 5e3); } }
  eq('muchas operaciones en la partida', n, 6); eq('total de operaciones', j.ops.length, 10);
  eq('fin', R.abrir(p, 'j2', 1, 50, 100, T0 + 30 * MIN).error, 'La partida terminó'); }
// Tiempos (regla del 29 nov): con una abierta, 5 min entre aperturas; si ya cerró, 10 s para reabrir
{ const p = partida(2);
  R.abrir(p, 'j1', 1, 50, 100, T0);
  eq('con una abierta espera 5 min', R.abrir(p, 'j1', 1, 50, 100, T0 + 60e3).error, 'Espera 4 min 00 s para abrir otra');
  R.cerrar(p, 'j1', 100, T0 + 90e3);
  eq('a los 5 s de cerrar no', R.abrir(p, 'j1', 1, 50, 100, T0 + 95e3).error, 'Espera 5 s para abrir otra');
  eq('a los 10 s de cerrar sí', R.abrir(p, 'j1', 1, 50, 100, T0 + 100e3).ok, true); }
// Sin saldo libre: con 100 % abierto no cabe otra
{ const p = partida(2); R.abrir(p, 'j1', 1, 100, 100, T0); eq('sin saldo libre', R.abrir(p, 'j1', 1, 50, 100, T0 + 5 * MIN).error, 'Sin saldo libre: cierra una operación'); }
// El libre descuenta la pérdida abierta: nunca más de x30 sobre lo que de verdad tiene
{ const p = partida(2), j = p.jugadores[0];
  R.abrir(p, 'j1', 1, 50, 100, T0);                       // margen 500
  eq('libre con pérdida abierta', R.saldoLibre(j, 97.5), 125);   // equity 625 − 500
  R.abrir(p, 'j1', 1, 100, 97.5, T0 + 5 * MIN); eq('margen 2da limitado', j.posiciones[1].margen, 125);
  const nocional = j.posiciones.reduce((a, s) => a + s.qty * 97.5, 0);
  eq('exposición ≤ 30 × equity', nocional <= 30 * R.equity(j, 97.5) + 0.01, true); }
// Margen cruzado: dos abiertas comparten el saldo; si el total llega a cero se cierran todas
{ const p = partida(2), j = p.jugadores[0];
  R.abrir(p, 'j1', 1, 50, 100, T0); R.abrir(p, 'j1', 1, 100, 100, T0 + 5 * MIN);   // 500 + 500 de margen, 30.000 nocional
  eq('equity con 2', R.r2(R.equity(j, 101)), 1300);
  const ev = R.vigilar(p, 96.6, T0 + 6 * MIN);
  eq('liquida todas', [ev, j.posiciones.length, j.saldo, j.perdio], [[['j1', 'saldo_cero']], 0, 0, true]); }
// Cerrar a mano una perdedora mientras otra gana: no liquida si el total sigue positivo
{ const p = partida(2), j = p.jugadores[0];
  R.abrir(p, 'j1', 1, 50, 100, T0); R.abrir(p, 'j1', -1, 100, 100, T0 + 5 * MIN);
  const r = R.cerrar(p, 'j1', 103, T0 + 6 * MIN, 'manual', 2);   // la venta pierde 15 % del nocional
  eq('no liquida con cobertura', [r.ok, j.perdio, j.posiciones.length], [true, false, 1]);
  R.terminar(p, 103, T0 + 30 * MIN); eq('saldo final', j.saldo, R.r2(1000 + 500 * 30 * 0.03 - 500 * 30 * 0.03)); }

// Al terminar, lo abierto se cierra solo y cuenta
{ const p = partida(2); R.abrir(p, 'j1', 1, 50, 100, T0); const r = R.terminar(p, 100.5, T0 + 30 * MIN);
  eq('cierre fin', p.jugadores[0].ops[0].motivo, 'fin_partida'); eq('cierre fin gana', r.ganador, 'j1'); }

// Algoritmo por desconexión: opera después de 5 minutos, entrada lógica con stop y objetivo
function velasTendencia(n, sube) { const v = []; let p = 100; for (let i = 0; i < n; i++) { const o = p; p += sube ? 0.05 + (i % 3 === 0 ? -0.04 : 0) : -0.05; v.push({ t: i, o, h: Math.max(o, p) + 0.02, l: Math.min(o, p) - 0.02, c: p }); } return v; }
{ const p = partida(2); p.jugadores[1].desconectadoDesde = T0;
  const vs = velasTendencia(40, true); vs.push({ t: 41, o: vs[39].c, h: vs[39].c + 0.01, l: vs[39].c - 1, c: vs[39].c - 0.9 });
  eq('antes de 5 min no opera', R.turnoAlgoritmo(p, vs[40].c, T0 + 4 * MIN, vs), []);
  const s = R.señalAlgoritmo(vs, vs[40].c, false);
  eq('señal compra', s && s.dir, 1); eq('stop bajo el precio', s && s.sl < vs[40].c, true); eq('objetivo arriba', s && s.tp > vs[40].c, true);
  eq('opera a los 5 min', R.turnoAlgoritmo(p, vs[40].c, T0 + 5 * MIN, vs), ['j2']);
  eq('algo 50%', p.jugadores[1].posiciones[0].pct, 50); eq('algo marcado', p.jugadores[1].posiciones[0].algo, true); }
// El algoritmo espera 5 min tras cerrar (las personas, 10 s)
{ const p = partida(2); p.jugadores[1].desconectadoDesde = T0;
  const vs = velasTendencia(40, true); vs.push({ t: 41, o: vs[39].c, h: vs[39].c + 0.01, l: vs[39].c - 1, c: vs[39].c - 0.9 });
  R.turnoAlgoritmo(p, vs[40].c, T0 + 5 * MIN, vs); const id = p.jugadores[1].posiciones[0].id;
  R.cerrar(p, 'j2', vs[40].c, T0 + 6 * MIN, 'algo_stop', id);
  eq('algoritmo no reabre a los 30 s', R.turnoAlgoritmo(p, vs[40].c, T0 + 6 * MIN + 30e3, vs), []);
  eq('algoritmo reabre a los 5 min', R.turnoAlgoritmo(p, vs[40].c, T0 + 11 * MIN, vs), ['j2']); }
// Algoritmo gana: 50 % de la ganancia neta. 2 jugadores: 5 + 4 × 0.5 = 7
{ const p = partida(2); R.abrir(p, 'j2', 1, 50, 100, T0, true, { sl: 90, tp: 200 }); R.cerrar(p, 'j2', 101, T0 + MIN);
  const r = R.terminar(p, 101, T0 + 30 * MIN); eq('algo gana 2', r.pagos.j2, 7); eq('tarifa algo 2', r.ingresos.tarifaAlgo, 2); }
{ const p = partida(3); R.abrir(p, 'j2', 1, 50, 100, T0, true, { sl: 90, tp: 200 }); R.cerrar(p, 'j2', 101, T0 + MIN);
  const r = R.terminar(p, 101, T0 + 30 * MIN); eq('algo gana 3', r.pagos.j2, 9.25); eq('tarifa algo 3', r.ingresos.tarifaAlgo, 4.25); }
// Algoritmo obligado a operar al final si el jugador no había operado
{ const p = partida(2); p.jugadores[0].desconectadoDesde = T0; const plano = Array.from({ length: 30 }, (_, i) => ({ t: i, o: 100, h: 100.01, l: 99.99, c: 100 }));
  eq('sin señal no opera', R.turnoAlgoritmo(p, 100, T0 + 10 * MIN, plano), []);
  eq('obligado al final', R.turnoAlgoritmo(p, 100, T0 + 28 * MIN, plano), ['j1']); }
// Stop del algoritmo
{ const p = partida(2); R.abrir(p, 'j1', 1, 50, 100, T0, true, { sl: 99, tp: 102 }); eq('algo stop', R.vigilar(p, 98.9, T0 + MIN), [['j1', 'algo_stop']]); }

// Oro: cerrado sábado, abierto lunes (hora de Nueva York)
eq('oro sabado', R.oroAbierto(Date.parse('2026-11-28T15:00:00Z')), false);
eq('oro lunes', R.oroAbierto(Date.parse('2026-11-30T15:00:00Z')), true);
eq('oro domingo 19h NY', R.oroAbierto(Date.parse('2026-11-30T00:30:00Z')), true);
eq('oro pausa diaria', R.oroAbierto(Date.parse('2026-12-01T22:30:00Z')), false);

// Contabilidad: asientos cuadrados, ingreso nacional/internacional repartido por jugador
{ const libro = []; const p = partida(3); op(p, 'j1', 1, 50, 100, 101, T0, T0 + MIN);
  const r = R.terminar(p, 101, T0 + 30 * MIN);
  R.asientosResultado(libro, T0, p, r, id => ({ j1: 'CO', j2: 'VE', j3: 'CO' })[id]);
  const rep = R.reporteIngresos(libro);
  eq('ingreso total', rep.total, 1.5); eq('nacional', rep.nacional.comision, 1); eq('internacional', rep.internacional.comision, 0.5);
  eq('por pais', rep.porPais, { CO: 1, VE: 0.5 });
  let malo = false; try { R.asiento(libro, 0, 'x', [{ cuenta: 'a', debe: 1 }, { cuenta: 'b', haber: 2 }]); } catch (e) { malo = true; } eq('rechaza descuadre', malo, true); }

// Barrido: 2.000 partidas al azar, cada una debe cuadrar al centavo
{ let fallas = 0;
  for (let k = 0; k < 2000; k++) {
    const n = Math.random() < 0.5 ? 2 : 3, p = partida(n); let precio = 100;
    for (const j of p.jugadores) {
      if (Math.random() < 0.2) continue;
      if (Math.random() < 0.15) j.desconectadoDesde = T0;
      let t = T0;
      for (let i = 0; i < 3; i++) {
        const a = R.abrir(p, j.id, Math.random() < 0.5 ? 1 : -1, [50, 75, 100][k % 3], precio, t, j.desconectadoDesde !== null);
        if (!a.ok) break;
        precio *= 1 + (Math.random() - 0.5) * 0.06;
        R.vigilar(p, precio, t + 60e3); if (j.posiciones.length && Math.random() < 0.5) R.cerrar(p, j.id, precio, t + 2 * 60e3, 'manual', j.posiciones[0].id);
        t += 6 * 60e3;
      }
    }
    try { const r = R.terminar(p, precio, T0 + 30 * MIN); if (p.jugadores.some(j => j.saldo < 0)) fallas++; if (r.ganador && !r.orden.length) fallas++; } catch (e) { fallas++; console.log(e.message); }
  }
  eq('barrido 2000 sin descuadres', fallas, 0); }

console.log('reglas: ' + ok + ' bien, ' + mal + ' mal');
process.exit(mal ? 1 : 0);
