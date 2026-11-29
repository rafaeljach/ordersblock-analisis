'use strict';
// Bots con un analizador simulado (mismo formato que /prediccion/BTC y /analisis/XAUUSD del droplet).
// Reloj 120 veces más rápido: una partida de 30 min dura 15 s.
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { crearServidor } = require('../server');
const B = require('../bots');

let ok = 0, mal = 0;
const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) ok++; else { mal++; console.log('FALLA ' + n + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); } };
const V = 120, base = Date.parse('2026-11-30T15:00:00Z'), t0 = Date.now();
const ahora = () => base + (Date.now() - t0) * V;
const espera = ms => new Promise(r => setTimeout(r, ms));
const SEG = Number(process.env.BOTS_S || 100);

// Genoma: mutar se queda dentro de los límites
for (let i = 0; i < 500; i++) { const g = B.mutar(B.genomaAzar()); if (g.umbral < 50 || g.umbral > 70 || g.tp < 0.05 || g.sl < 0.05 || ![50, 75, 100].includes(g.pct)) { mal++; console.log('FALLA genoma', g); break; } }
ok++;

// La señal de personas nunca usa a los rivales de la partida en curso, y cada operación cuenta una vez
{ const S = { usuarios: {} }; let n = 0; const T = 1_900_000_000_000;
  const k = B.crearBots({ S, cfg: {}, ahora: () => T, log: () => {}, registrarBot: a => { const id = 'b' + (n++); S.usuarios[id] = { id, bot: true }; return id; }, recargar: () => {}, cantidad: 2 });
  const p = { activo: 'BTC', jugadores: [{ id: 'humano1', ops: [{ dir: 1, pnl: 5, tCierra: T - 60e3 }] }, { id: k.lista[0].id, ops: [], saldo: 1000 }] };
  k.aprender(p, { pagos: { humano1: 9 }, ganador: 'humano1' });
  eq('señal de personas existe', k._pHumanos('BTC', T, []) > 0.5, true);
  eq('excluye al rival actual', k._pHumanos('BTC', T, ['humano1']), 0.5);
  k.aprender(p, { pagos: { humano1: 9 }, ganador: 'humano1' });
  eq('una vez por operación no infla', k._pHumanos('BTC', T, []), 0.75); }

(async () => {
  // Analizador simulado
  const llamadas = [];
  let caido = false;
  const analizador = http.createServer((req, res) => {
    llamadas.push({ url: req.url, key: req.headers['x-api-key'], usuario: req.headers['x-usuario'] });
    if (req.headers['x-api-key'] !== 'clave-analizador') { res.writeHead(401); return res.end('{"ok":false}'); }
    if (caido) { res.writeHead(503); return res.end('{"ok":false,"error":"caido"}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.startsWith('/analisis/BTC')) return res.end(JSON.stringify({ ok: true, datos: { plan: { entrada: 91000, sl: 90600, objetivos: [{ etiqueta: 'TP1', precio: 91400, rr: 1 }, { etiqueta: 'TP2', precio: 91800, rr: 2 }, { etiqueta: 'TP3', precio: 92400, rr: 3.5 }], aseguramiento: { precio: 91300, porcentaje: 50 }, prob_tp_antes_que_sl_pct: 58, rr: 1 } } }));
    if (req.url.startsWith('/analisis/XAUUSD')) return res.end(JSON.stringify({ ok: true, datos: { plan: { entrada: 2650, sl: 2640, objetivos: [{ etiqueta: 'TP1', precio: 2660, rr: 1 }], prob_tp_antes_que_sl_pct: 61 } } }));
    res.end('{"ok":false}');
  });
  await new Promise(r => analizador.listen(0, '127.0.0.1', r));
  const archivo = path.join(os.tmpdir(), 'cyg_bots_' + process.pid + '.json');
  const s = crearServidor({ modoPrecios: 'sim', ahora, log: () => {}, archivo, adminKey: 'k', frescoMs: 5e3 * V, nBots: 6, maxPartidasBots: 3,
    analizadorUrl: 'http://127.0.0.1:' + analizador.address().port, apiKeyAnalizador: 'clave-analizador' });
  const port = await s.iniciar(0);
  const P = (ruta, b, tok) => new Promise(ok => { const d = JSON.stringify(b || {}); const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/' + ruta, headers: { 'content-type': 'application/json', 'x-token': tok || '' } }, r => { let x = ''; r.on('data', c => x += c); r.on('end', () => ok(JSON.parse(x))); }); q.end(d); });

  eq('6 bots creados', s.S.bots.lista.length, 6);
  eq('bots marcados con país BOT', Object.values(s.S.usuarios).filter(u => u.bot && u.pais === 'BOT').length, 6);

  // Una persona sola: a los 15 s (de reloj de la partida) juega con un bot
  const tok = (await P('registro', { alias: 'Probador', pais: 'CO', mayor18: true, email: 'probador@prueba.co', clave: 'clave-segura-1' })).token;
  await P('buscar', { modo: 'practica' }, tok);
  let conHumano = null, maxEntreBots = 0, maxPorBot = 0, analisisProbado = false;
  const fin = Date.now() + SEG * 1000;
  let mitad = false;
  while (Date.now() < fin) {
    const vivas = Object.values(s.S.partidas).filter(p => p.estado === 'en_curso');
    const entreBots = vivas.filter(p => p.jugadores.every(j => s.S.usuarios[j.id].bot)).length;
    maxEntreBots = Math.max(maxEntreBots, entreBots);
    for (const b of s.S.bots.lista) maxPorBot = Math.max(maxPorBot, vivas.filter(p => p.jugadores.some(j => j.id === b.id)).length);
    if (!conHumano) conHumano = vivas.find(p => p.jugadores.some(j => j.alias === 'Probador'));
    if (conHumano && !analisisProbado && conHumano.estado === 'en_curso' && !caido) {
      const antes = llamadas.length;
      let a1 = await P('analisis', { partida: conHumano.id }, tok);
      for (let k = 0; k < 20 && a1.fuente !== 'analizador'; k++) { await espera(100); a1 = await P('analisis', { partida: conHumano.id }, tok); }
      const a2 = await P('analisis', { partida: conHumano.id }, tok);
      eq('jugador ve el análisis del analizador', a1.ok && a1.fuente === 'analizador' && a1.detalle.tipo === 'plan', true);
      eq('LONG/SHORT con entrada, stop y objetivos', ['LONG', 'SHORT'].includes(a1.detalle.lado) && a1.detalle.entrada > 0 && a1.detalle.sl > 0 && a1.detalle.objetivos.length >= 1, true);
      const pr0 = s.precios.ultimo[conHumano.activo].p;
      eq('niveles llevados al precio de la partida', Math.abs(a1.detalle.entrada - pr0) / pr0 < 0.01, true);
      eq('misma lectura sin consultas extra', a2.fuente === 'analizador' && llamadas.length - antes <= 1, true);
      eq('ajeno no ve partidas de otros', (await P('analisis', { partida: 'pnoexiste' }, tok)).error, 'Partida no encontrada');
      analisisProbado = true;
    }
    // A mitad de la prueba el analizador se cae: los bots deben seguir con el respaldo
    if (!mitad && Date.now() > fin - SEG * 500) { mitad = true; caido = true; }
    await espera(250);
  }
  caido = false;
  const lim = Date.now() + 20e3;
  while (Object.values(s.S.partidas).some(p => p.estado === 'en_curso') && Date.now() < lim) { s.ciclo(); await espera(250); }

  const r = s.resumenAdmin();
  const todas = [...Object.values(s.S.partidas), ...s.S.historial];
  const bloques = Math.ceil((ahora() - base) / (30 * 60e3)) + 1;
  eq('se probó el análisis del jugador', analisisProbado, true);
  eq('persona sola juega con un bot', !!conHumano && conHumano.jugadores.some(j => s.S.usuarios[j.id].bot), true);
  eq('máximo 3 partidas entre bots a la vez', maxEntreBots <= 3 && maxEntreBots >= 1, true);
  eq('un bot nunca en más de 2 partidas', maxPorBot <= 2, true);
  eq('hubo muchas partidas de bots', todas.length >= 15, true);
  eq('clave y usuario en cada consulta', llamadas.every(l => l.key === 'clave-analizador' && l.usuario === 'bot-compite'), true);
  const btc = llamadas.filter(l => l.url.startsWith('/analisis/BTC')).length, oro = llamadas.filter(l => l.url.startsWith('/analisis/XAUUSD')).length;
  eq('máximo 1 consulta por bloque de 30 min y activo (+ reintentos tras caída)', btc <= bloques + 3 && oro <= bloques + 3, true);
  eq('oro sin fundamental (no gasta noticias)', llamadas.filter(l => l.url.startsWith('/analisis')).every(l => l.url.includes('fundamental=0')), true);
  eq('cuadra con bots', r.cuadre.cuadra && r.cuadre.descuadres.length === 0, true);
  eq('v6 · los bots no generan ni pierden dinero: cero ingresos de bots', r.ingresos.total === 0 && !Object.keys(r.ingresos.bots).length, true);
  eq('v6 · ninguna partida con bot tiene asientos en el libro', s.S.libro.every(a => !a.partida || !(s.S.partidas[a.partida] || {}).modo || s.S.partidas[a.partida].modo !== 'practica') && todas.every(p => p.modo === 'practica'), true);
  eq('v6 · la práctica no le cobró al probador', s.S.usuarios[Object.keys(s.S.usuarios).find(k => s.S.usuarios[k].alias === 'Probador')].saldo === 50, true);
  eq('aprendieron (evolución)', r.bots.cambios.length >= 1, true);
  eq('midió aciertos del analizador', r.analizador.total >= 1, true);
  eq('respaldo cuando el analizador cae', r.analizador.errores >= 1, true);
  eq('ninguna partida pasada de su hora', todas.every(p => p.estado !== 'en_curso' || p.tFin > ahora() - 60e3 * V / 60), true);
  const humanos = Object.values(s.S.usuarios).filter(u => !u.bot);
  eq('advertencias solo a personas', s.S.advertencias.every(a => !s.S.usuarios[a.usuario].bot), true);
  console.log('   partidas:', todas.length, '· consultas BTC/oro:', btc, oro, '· bloques:', bloques, '· cambios de genoma:', r.bots.cambios.length,
    '· acierto analizador:', r.analizador.aciertoPct, '% de', r.analizador.total, '· generación', r.bots.generacion);
  console.log('   ingresos personas:', r.ingresos.totalPersonas, '· bots:', JSON.stringify(r.ingresos.bots));
  s.parar(); analizador.close(); try { fs.unlinkSync(archivo); } catch (e) {}
  console.log('bots: ' + ok + ' bien, ' + mal + ' mal');
  process.exit(mal ? 1 : 0);
})().catch(e => { console.log('ERROR', e); process.exit(1); });
