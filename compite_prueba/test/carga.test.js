'use strict';
// Varias personas a la vez: 15 jugadores simulados por HTTP real, reloj 60 veces más rápido
// (una partida de 30 minutos dura 30 segundos). Algunos se desconectan a propósito.
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { crearServidor } = require('../server');

const VELOC = 60, base = Date.parse('2026-11-30T15:00:00Z'), inicio = Date.now();
const ahora = () => base + (Date.now() - inicio) * VELOC;
const archivo = path.join(os.tmpdir(), 'cyg_carga_' + process.pid + '.json');
const DURACION_REAL_S = Number(process.env.CARGA_S || 150);
const N = Number(process.env.CARGA_N || 15);
let errores = [], latencias = [], preciosSSE = 0, estadosSSE = 0;

const agente = new http.Agent({ keepAlive: true, maxSockets: 64 });
function pedir(port, ruta, cuerpo, tok) {
  return new Promise(ok => {
    const t0 = Date.now(), data = JSON.stringify(cuerpo || {});
    const r = http.request({ agent: agente, host: '127.0.0.1', port, method: 'POST', path: '/api/' + ruta, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-token': tok || '' } }, res => {
      let s = ''; res.on('data', c => s += c); res.on('end', () => { latencias.push(Date.now() - t0); let j = {}; try { j = JSON.parse(s); } catch (e) { errores.push('json ' + ruta); } if (res.statusCode >= 500) errores.push(ruta + ' ' + res.statusCode); ok(j); });
    });
    r.on('error', e => { errores.push(ruta + ' ' + e.message); ok({}); }); r.end(data);
  });
}

(async () => {
  const s = crearServidor({ modoPrecios: 'sim', ahora, log: () => {}, archivo, adminKey: 'k', frescoMs: 5e3 * VELOC, nBots: 0 });
  const port = await s.iniciar(0);
  const bots = [];
  const paises = ['CO', 'CO', 'VE', 'US', 'CO', 'EC', 'VE', 'MX'];
  for (let i = 0; i < N; i++) {
    const r = await new Promise(ok => { const d = JSON.stringify({ alias: 'bot' + i, pais: paises[i % paises.length], mayor18: true, email: 'carga' + i + '@prueba.co', clave: 'clave-segura-1' }); const q = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/registro', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.' + i } }, res => { let s = ''; res.on('data', x => s += x); res.on('end', () => ok(JSON.parse(s))); }); q.end(d); });
    bots.push({ i, tok: r.token, estado: null, sse: null, conectado: true, flojo: i % 5 === 4 });
  }
  async function conectar(b) {
    const bol = (await pedir(port, 'boleto', {}, b.tok)).boleto;
    b.sse = http.get({ agent: false, host: '127.0.0.1', port, path: '/api/eventos?boleto=' + bol }, res => {
      let buf = '';
      res.on('data', c => { buf += c; let k; while ((k = buf.indexOf('\n\n')) >= 0) { const bloque = buf.slice(0, k); buf = buf.slice(k + 2); for (const l of bloque.split('\n')) if (l.startsWith('data: ')) { const m = JSON.parse(l.slice(6)); if (m.tipo === 'precio') preciosSSE++; else { estadosSSE++; b.estado = m; } } } });
    });
    b.sse.on('error', () => {});
    b.conectado = true;
  }
  for (const b of bots) await conectar(b);

  const fin = Date.now() + DURACION_REAL_S * 1000;
  let maxSimult = 0;
  while (Date.now() < fin) {
    for (const b of bots) {
      const e = b.estado; if (!e) continue;
      // Los "flojos" se desconectan a ratos (el algoritmo debe operar por ellos)
      if (b.flojo && Math.random() < 0.02) { if (b.conectado) { b.sse.destroy(); b.conectado = false; } else await conectar(b); }
      if (!b.conectado) continue;
      if (e.usuario.hoy.advertencia) await pedir(port, 'advertencia', { acepta: Math.random() < 0.8 }, b.tok);
      const vivas = e.partidas.filter(p => p.estado === 'en_curso');
      maxSimult = Math.max(maxSimult, vivas.length);
      if (vivas.length + e.usuario.enCola < 2 && e.usuario.disponible >= 5 && Math.random() < 0.3) await pedir(port, 'buscar', {}, b.tok);
      for (const p of vivas) {
        const yo = p.jugadores.find(j => j.yo);
        if (yo.posiciones.length && Math.random() < 0.15) await pedir(port, 'orden', { partida: p.id, accion: 'cerrar', posicion: yo.posiciones[Math.floor(Math.random() * yo.posiciones.length)].id }, b.tok);
        else if (!yo.bloqueo && Math.random() < 0.2) await pedir(port, 'orden', { partida: p.id, accion: 'abrir', dir: Math.random() < 0.5 ? 1 : -1, pct: [50, 75, 100][Math.floor(Math.random() * 3)] }, b.tok);
      }
    }
    // cuadre en cada vuelta
    const r = s.resumenAdmin();
    if (!r.cuadre.cuadra || r.cuadre.descuadres.length) errores.push('descuadre ' + JSON.stringify(r.cuadre));
    for (const u of Object.values(s.S.usuarios)) if (u.saldo < 0) errores.push('saldo negativo ' + u.alias);
    await new Promise(r => setTimeout(r, 300));
  }
  // dejar terminar lo que esté en curso
  for (const b of bots) await pedir(port, 'cancelar', {}, b.tok);
  const tLim = Date.now() + 40e3;
  while (Object.values(s.S.partidas).some(p => p.estado === 'en_curso') && Date.now() < tLim) await new Promise(r => setTimeout(r, 500));

  const r = s.resumenAdmin();
  const ps = [...Object.values(s.S.partidas), ...s.S.historial];   // las viejas ya pasaron al historial
  const casos = {}; for (const p of ps) { const k = p.resultado ? p.resultado.caso : p.caso; if (k) casos[k] = (casos[k] || 0) + 1; }
  const algoOps = Object.values(r.ingresos.nacional.tarifaAlgo ? r.ingresos.nacional : {}).length + Object.values(r.ingresos.internacional.tarifaAlgo ? r.ingresos.internacional : {}).length ? 'sí (hubo tarifa del algoritmo)' : 'no';
  const tamaños = {}; for (const p of ps) tamaños[(p.jugadores || []).length] = (tamaños[p.jugadores.length] || 0) + 1;
  latencias.sort((a, b) => a - b);
  const p95 = latencias[Math.floor(latencias.length * 0.95)] || 0;
  const segs = DURACION_REAL_S;
  const resumen = {
    jugadores: N, partidas: ps.length, porTamaño: tamaños, terminadas: ps.filter(p => p.estado === 'terminada').length, anuladas: ps.filter(p => p.estado === 'anulada').length, enCurso: ps.filter(p => p.estado === 'en_curso').length,
    casos, operacionesDelAlgoritmo: algoOps, maxSimultaneasPorJugador: maxSimult, peticiones: latencias.length, latenciaP95ms: p95,
    preciosSSEporJugadorPorSeg: +(preciosSSE / N / segs).toFixed(2), cuadra: r.cuadre.cuadra, ingresos: r.ingresos.total,
    nacional: r.ingresos.nacional, internacional: r.ingresos.internacional, errores: errores.slice(0, 10), nErrores: errores.length };
  console.log(JSON.stringify(resumen, null, 1));
  const bien = errores.length === 0 && r.cuadre.cuadra && resumen.enCurso === 0 && maxSimult <= 2 && ps.length >= 10 && resumen.preciosSSEporJugadorPorSeg >= 1.6 && p95 < 200;
  console.log(bien ? 'carga: BIEN' : 'carga: MAL');
  s.parar(); bots.forEach(b => b.sse && b.sse.destroy()); try { fs.unlinkSync(archivo); } catch (e) {}
  process.exit(bien ? 0 : 1);
})();
