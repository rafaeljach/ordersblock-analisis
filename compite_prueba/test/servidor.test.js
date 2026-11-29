'use strict';
// Prueba de punta a punta del servidor con reloj simulado, precios empujados y varias personas por HTTP.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearServidor } = require('../server');

let ok = 0, mal = 0;
function eq(n, a, b) { const s = JSON.stringify(a) === JSON.stringify(b); if (s) ok++; else { mal++; console.log('FALLA ' + n + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); } }
const archivo = path.join(os.tmpdir(), 'cyg_test_' + process.pid + '.json');
try { fs.unlinkSync(archivo); } catch (e) {}
let T = Date.parse('2026-11-30T15:00:00Z');   // lunes: oro abierto
let precio = { BTC: 90000, ORO: 2650 };

function pedir(port, metodo, ruta, cuerpo, hdr = {}) {
  return new Promise((ok, mal) => {
    const data = cuerpo ? JSON.stringify(cuerpo) : '';
    const r = http.request({ host: '127.0.0.1', port, method: metodo, path: ruta, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), ...hdr } }, res => {
      let s = ''; res.on('data', c => s += c); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (e) {} ok({ status: res.statusCode, j }); });
    });
    r.on('error', mal); r.end(data);
  });
}
async function abrirSSE(port, token) {
  const b = (await pedir(port, 'POST', '/api/boleto', {}, { 'x-token': token })).j.boleto;
  return new Promise(ok => { const r = http.get({ host: '127.0.0.1', port, path: '/api/eventos?boleto=' + b }, res => { const msgs = []; res.on('data', c => { for (const l of String(c).split('\n')) if (l.startsWith('data: ')) msgs.push(JSON.parse(l.slice(6))); }); ok({ req: r, res, msgs }); }); });
}
const espera = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const s = crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo, adminKey: 'clave-test', nBots: 0 });
  const port = await s.iniciar(0);
  const empujar = () => { for (const a of ['BTC', 'ORO']) s.precios.tick(a, precio[a], T, 'test'); };
  // 40 minutos de historia en tendencia alcista para el algoritmo
  for (let i = 40; i > 0; i--) { const tt = T - i * 60e3; precio.BTC += 15; precio.ORO += 0.5; s.precios.tick('BTC', precio.BTC, tt, 'test'); s.precios.tick('ORO', precio.ORO, tt, 'test'); }
  empujar();
  const P = (ruta, b, tok) => pedir(port, 'POST', '/api/' + ruta, b, tok ? { 'x-token': tok } : {});

  // Registro
  eq('sin 18', (await P('registro', { alias: 'Ana', pais: 'CO', mayor18: false })).j.error, 'Debes declarar que eres mayor de 18 años');
  eq('pais', (await P('registro', { alias: 'Ana', pais: 'XX', mayor18: true })).j.error, 'Elige tu país de residencia');
  eq('alias corto', (await P('registro', { alias: 'A', pais: 'CO', mayor18: true })).j.error, 'El alias va de 3 a 16 letras, números o _');
  const tk = {};
  for (const [a, p] of [['Ana', 'CO'], ['Beto', 'VE'], ['Caro', 'CO'], ['Dani', 'US'], ['Eli', 'CO']]) tk[a] = (await P('registro', { alias: a, pais: p, mayor18: true, email: a.toLowerCase() + '@prueba.co', clave: 'clave-segura-' + a })).j.token;
  eq('alias bot_ reservado', (await P('registro', { alias: 'bot_Falso', pais: 'CO', mayor18: true })).j.error, 'Los alias que empiezan con bot_ son de los bots de práctica');
  eq('alias repetido', (await P('registro', { alias: 'ana', pais: 'CO', mayor18: true })).j.error, 'Ese alias ya existe');
  eq('sesion invalida', (await P('buscar', {}, 'xxx')).status, 401);

  // Ana conectada por SSE; Beto nunca se conecta
  const sseAna = await abrirSSE(port, tk.Ana);
  await espera(50);
  eq('sse estado inicial', sseAna.msgs[0] && sseAna.msgs[0].usuario.alias, 'Ana');
  eq('sse saldo inicial', sseAna.msgs[0].usuario.saldo, 50);
  eq('token en la URL ya no sirve', (await pedir(port, 'GET', '/api/eventos?token=' + tk.Ana)).status, 401);
  const bol = (await P('boleto', {}, tk.Ana)).j.boleto;
  const usar1 = await new Promise(ok => http.get({ host: '127.0.0.1', port, path: '/api/eventos?boleto=' + bol }, res => { ok(res.statusCode); res.destroy(); }));
  const usar2 = (await pedir(port, 'GET', '/api/eventos?boleto=' + bol)).status;
  eq('boleto de un solo uso', [usar1, usar2], [200, 401]);
  const extra = []; for (let i = 0; i < 4; i++) extra.push(await abrirSSE(port, tk.Ana));
  await espera(50);
  eq('máximo 3 pestañas', extra.filter(x => x.res.statusCode === 200).length, 2);   // ya había 1 abierta
  extra.forEach(x => x.req.destroy()); await espera(50);
  await espera(50);

  // Ana y Beto esperan: hasta 15 s se espera un tercero
  eq('buscar', (await P('buscar', {}, tk.Ana)).j.ok, true);
  eq('buscar beto', (await P('buscar', {}, tk.Beto)).j.ok, true);
  s.ciclo();
  eq('espera tercero', Object.keys(s.S.partidas).length, 0);
  T += 16e3; empujar(); s.ciclo();
  const p2 = Object.values(s.S.partidas)[0];
  eq('partida de 2', p2 && p2.jugadores.length, 2);
  eq('beto desconectado desde el inicio', p2.jugadores.find(j => j.alias === 'Beto').desconectadoDesde !== null, true);
  eq('ana conectada', p2.jugadores.find(j => j.alias === 'Ana').desconectadoDesde, null);
  eq('inscripcion cobrada', s.S.usuarios[p2.jugadores[0].id].saldo, 45);

  // Caro, Dani y Eli: partida de 3 inmediata
  for (const a of ['Caro', 'Dani', 'Eli']) await P('buscar', {}, tk[a]);
  s.ciclo();
  const p3 = Object.values(s.S.partidas).find(p => p.jugadores.length === 3);
  eq('partida de 3', !!p3, true);

  // Órdenes de Ana a precio del servidor
  let r = await P('orden', { partida: p2.id, accion: 'abrir', dir: 1, pct: 25 }, tk.Ana); eq('pct invalido', r.j.error, 'Solo 50 %, 75 % o 100 % del saldo');
  r = await P('orden', { partida: p2.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Ana); eq('abre', r.j.ok, true); eq('precio servidor', r.j.precio, precio[p2.activo]);
  eq('orden ajena', (await P('orden', { partida: p3.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Ana)).j.error, 'Partida no encontrada');
  precio.BTC += 90; precio.ORO += 3; T += 60e3; empujar(); s.ciclo();
  r = await P('orden', { partida: p2.id, accion: 'cerrar' }, tk.Ana); eq('cierra', r.j.ok, true);
  r = await P('orden', { partida: p2.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Ana); eq('gap 5 min', /^Espera/.test(r.j.error), true);
  // Precio viejo: se rechaza
  T += (p3.activo === 'ORO' ? 61e3 : 6e3); r = await P('orden', { partida: p3.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Caro); eq('sin precio fresco', r.j.error, 'Sin precio en este momento, intenta de nuevo');
  empujar();
  r = await P('orden', { partida: p3.id, accion: 'abrir', dir: -1, pct: 100 }, tk.Caro); eq('caro abre', r.j.ok, true);
  const an = (await P('analisis', { partida: p3.id }, tk.Caro)).j;
  eq('análisis sin clave del analizador: respaldo', [an.ok, an.fuente, an.detalle.tipo], [true, 'respaldo', 'respaldo']);
  eq('análisis de partida ajena', (await P('analisis', { partida: p3.id }, tk.Ana)).j.error, 'Partida no encontrada');
  r = await P('orden', { partida: p3.id, accion: 'abrir', dir: 1, pct: 75 }, tk.Dani); eq('dani abre', r.j.ok, true);

  // Ana se desconecta: después de 5 minutos opera el algoritmo si hay señal
  sseAna.req.destroy(); await espera(50);
  eq('ana desconectada', p2.jugadores.find(j => j.alias === 'Ana').desconectadoDesde !== null, true);
  // 29 minutos en tendencia alcista, paso de 5 s
  while (T < p2.tFin + 1000) { precio.BTC += 0.6; precio.ORO += 0.02; T += 5e3; empujar(); s.ciclo(); }
  s.ciclo();
  eq('p2 terminada', p2.estado, 'terminada'); eq('p3 terminada', p3.estado, 'terminada');
  const beto = p2.jugadores.find(j => j.alias === 'Beto');
  eq('algoritmo operó por Beto', beto.ops.length > 0 && beto.ops.every(o => o.algo), true);
  eq('cierre de partida p3', p3.jugadores.find(j => j.alias === 'Dani').ops[0].motivo, 'fin_partida');
  eq('p3 ganador Dani (compró en subida)', s.S.usuarios[p3.resultado.ganador].alias, 'Dani');
  const eli = p3.jugadores.find(j => j.alias === 'Eli');
  eq('p3 Eli nunca se conectó: operó el algoritmo', eli.ops.length > 0 && eli.ops.every(o => o.algo), true);
  console.log('   p2:', p2.resultado.caso, p2.resultado.pagos, ' p3:', p3.resultado.caso);

  // Cuadre contable y reporte nacional/internacional
  let adm = await pedir(port, 'GET', '/api/admin/resumen'); eq('admin sin clave', adm.status, 403);
  adm = await pedir(port, 'GET', '/api/admin/resumen', null, { 'x-admin-key': 'clave-test' });
  eq('cuadra', adm.j.cuadre.cuadra, true); eq('sin descuadres por jugador', adm.j.cuadre.descuadres, []);
  eq('ingresos totales', adm.j.ingresos.total, (p2.resultado.ingresos.comision + p2.resultado.ingresos.tarifaAlgo + p2.resultado.ingresos.penalidad) + 1.5);
  eq('internacional = Beto(VE) mitad de p2 + Dani(US) tercio de p3', adm.j.ingresos.porPais.VE > 0 && adm.j.ingresos.porPais.US === 0.5, true);
  const suma = Object.values(adm.j.ingresos.nacional).reduce((a, b) => a + b, 0) + Object.values(adm.j.ingresos.internacional).reduce((a, b) => a + b, 0);
  eq('nacional + internacional = total', Math.abs(suma - adm.j.ingresos.total) < 0.001, true);

  // Ranking público solo con alias
  const rk = await pedir(port, 'GET', '/api/ranking');
  eq('ranking solo alias (sin nombre, correo ni país)', rk.j.every(x => Object.keys(x).join() === 'alias,bot,jugadas,ganadas,mejor'), true);

  // Advertencia al tercer partido perdido del día (Eli pierde 3 sin operar)
  for (let k = 0; k < 2; k++) {
    for (const a of ['Caro', 'Eli']) await P('buscar', {}, tk[a]);
    T += 16e3; empujar(); s.ciclo();
    const p = Object.values(s.S.partidas).find(x => x.estado === 'en_curso');
    await P('orden', { partida: p.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Caro);
    T = p.tFin + 1; empujar(); s.ciclo();
  }
  eq('eli advertida', s.S.usuarios[Object.keys(s.S.usuarios).find(id => s.S.usuarios[id].alias === 'Eli')].dia.pendiente, true);
  eq('bloquea buscar hasta responder', (await P('buscar', {}, tk.Eli)).j.advertencia, true);
  eq('acepta', (await P('advertencia', { acepta: true }, tk.Eli)).j.ok, true);
  eq('registro de aceptación', s.S.advertencias.slice(-1)[0].respuesta, 'acepto_seguir');
  eq('ya puede buscar', (await P('buscar', {}, tk.Eli)).j.ok, true);
  eq('solo una vez al día', (await P('advertencia', { acepta: true }, tk.Eli)).j.error, 'No hay advertencia pendiente');
  await P('cancelar', {}, tk.Eli);

  // Máximo 2 a la vez y saldo insuficiente
  await P('buscar', {}, tk.Ana); await P('buscar', {}, tk.Ana);
  eq('max 2', (await P('buscar', {}, tk.Ana)).j.error, 'Máximo 2 partidas a la vez (contando las que esperas)');
  await P('cancelar', {}, tk.Ana); await P('cancelar', {}, tk.Ana);

  // Límite de peticiones
  const ps = []; for (let i = 0; i < 14; i++) ps.push(P('cancelar', {}, tk.Dani));
  eq('limite 429', (await Promise.all(ps)).some(x => x.status === 429), true);

  // Precio caído al cierre: no se liquida con precio viejo, se anula y se devuelve la inscripción
  T += 2000; empujar();
  await P('buscar', {}, tk.Caro); await P('buscar', {}, tk.Dani); T += 16e3; empujar(); s.ciclo();
  const pc = Object.values(s.S.partidas).find(x => x.estado === 'en_curso');
  await P('orden', { partida: pc.id, accion: 'abrir', dir: 1, pct: 50 }, tk.Caro);
  const sCaro = s.S.usuarios[pc.jugadores.find(j => j.alias === 'Caro').id].saldo;
  T = pc.tFin + 1000; s.ciclo();                       // sin empujar precio: viejo
  eq('no liquida con precio viejo', pc.estado, 'en_curso');
  eq('no acepta órdenes con precio viejo', (await P('orden', { partida: pc.id, accion: 'cerrar' }, tk.Caro)).j.error, 'Sin precio en este momento, intenta de nuevo');
  T = pc.tFin + 120e3; s.ciclo();
  eq('anulada sin precio', [pc.estado, pc.motivo], ['anulada', 'sin precio confiable al cierre']);
  eq('inscripción devuelta', s.S.usuarios[pc.jugadores.find(j => j.alias === 'Caro').id].saldo, sCaro + 5);
  eq('cuadra tras anular', s.resumenAdmin().cuadre.cuadra, true);
  empujar();

  // Límite de registros por conexión
  const regs = []; for (let i = 0; i < 31; i++) regs.push((await pedir(port, 'POST', '/api/registro', { alias: 'Masivo' + i, pais: 'CO', mayor18: true, email: 'masivo' + i + '@prueba.co', clave: 'clave-segura-1' }, { 'cf-connecting-ip': '9.9.9.9' })).status);
  eq('registro limitado', regs.filter(x => x === 429).length, 1);
  // Clave de admin: intentos limitados
  const ints = []; for (let i = 0; i < 6; i++) ints.push((await pedir(port, 'GET', '/api/admin/resumen', null, { 'x-admin-key': 'mala', 'cf-connecting-ip': '8.8.8.8' })).status);
  eq('admin intentos', ints, [403, 403, 403, 403, 403, 429]);
  // Archivo: las partidas viejas salen de la memoria activa
  const antes = Object.keys(s.S.partidas).length; s.archivar(T + 3600e3);
  eq('archiva', Object.keys(s.S.partidas).length < antes && s.S.historial.length > 0, true);
  eq('cuadra tras archivar', s.resumenAdmin().cuadre.cuadra, true);

  // Panel de control
  const A = (ruta, b) => pedir(port, b ? 'POST' : 'GET', '/api/admin/' + ruta, b, { 'x-admin-key': 'clave-test' });
  T += 3000; empujar();
  await P('buscar', {}, tk.Dani);
  eq('cerrar sala', (await A('config', { salaAbierta: false })).j.config.salaAbierta, false);
  eq('al cerrar se vacía la espera', s.S.cola.length, 0);
  eq('sala cerrada no deja buscar', (await P('buscar', {}, tk.Dani)).j.error, 'La sala está cerrada por mantenimiento; vuelve en un rato');
  await A('config', { salaAbierta: true });
  eq('partidas de bots fuera de rango', (await A('config', { partidasBots: 9 })).j.error, 'Partidas de bots: 0 a 3');
  eq('duración por config', (await A('config', { duracionMin: 10 })).j.config.duracionMin, 10);
  await A('config', { duracionMin: 30 });
  eq('suspender', (await A('suspender', { alias: 'Eli', suspendido: true })).j.suspendido, true);
  eq('suspendido no busca', (await P('buscar', {}, tk.Eli)).j.error, 'Tu cuenta está suspendida');
  await A('suspender', { alias: 'Eli', suspendido: false });
  T += 2000; empujar();
  await P('buscar', {}, tk.Caro); await P('buscar', {}, tk.Dani); T += 16e3; empujar(); s.ciclo();
  const pv = Object.values(s.S.partidas).find(x => x.estado === 'en_curso');
  const resA = (await A('resumen')).j;
  eq('panel ve la partida en curso', resA.partidasLista.vivas.some(x => x.id === pv.id), true);
  eq('panel lista personas sin bots y sin datos privados', resA.usuariosLista.every(u => !('th' in u) && !('id' in u) && !('ph' in u) && !('sal' in u) && !/^[^*]+@/.test(u.email)), true);
  eq('anular desde el panel', (await A('anular', { partida: pv.id })).j.ok, true);
  eq('anulada', pv.estado, 'anulada');
  eq('cuadra tras anular desde el panel', s.resumenAdmin().cuadre.cuadra, true);
  const lib = (await A('libro')).j;
  eq('libro completo con alias', lib.libro.length === s.S.libro.length && Object.values(lib.usuarios).some(u => u.alias === 'Ana'), true);
  eq('panel sin clave no controla', (await pedir(port, 'POST', '/api/admin/config', { salaAbierta: false }, { 'x-admin-key': 'x' })).status, 403);

  // Reinicio con una partida en curso: se anula y se devuelve la inscripción
  T += 2000;
  await P('buscar', {}, tk.Ana); await P('buscar', {}, tk.Beto); T += 16e3; empujar(); s.ciclo();
  const viva = Object.values(s.S.partidas).find(x => x.estado === 'en_curso');
  eq('hay una viva', !!viva, true);
  const saldoAntes = s.S.usuarios[viva.jugadores[0].id].saldo;
  s.parar();
  const s2 = crearServidor({ modoPrecios: 'manual', ahora: () => T, log: () => {}, archivo, adminKey: 'clave-test', nBots: 0 });
  eq('anulada tras reinicio', s2.S.partidas[viva.id].estado, 'anulada');
  eq('devuelta', s2.S.usuarios[viva.jugadores[0].id].saldo, saldoAntes + 5);
  eq('cuadra tras reinicio', s2.resumenAdmin().cuadre.cuadra, true);

  try { fs.unlinkSync(archivo); } catch (e) {}
  console.log('servidor: ' + ok + ' bien, ' + mal + ' mal');
  process.exit(mal ? 1 : 0);
})().catch(e => { console.log('ERROR', e); process.exit(1); });
