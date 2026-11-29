'use strict';
// Precios del servidor: Coinbase por WebSocket (principal), Kraken (respaldo), simulado (pruebas).
// Este es el precio que cuenta para las órdenes. El gráfico del jugador va directo al exchange.

const PROD = {
  BTC: { cb: 'BTC-USD', kr: 'BTC/USD', krRest: 'XBTUSD' },
  ORO: { cb: 'PAXG-USD', kr: 'PAXG/USD', krRest: 'PAXGUSD' },
};
const ACTIVOS = Object.keys(PROD);
const MAX_VELAS = 600;

function crearPrecios({ modo = 'real', log = () => {}, ahora = () => Date.now() } = {}) {
  const ultimo = {};      // activo -> {p, t, fuente}
  const velas = {};       // activo -> [{t,o,h,l,c}] de 1 minuto
  const vivo = {};        // activo -> último precio real recibido de ese activo (los latidos NO lo renuevan)
  const latido = {};      // activo -> último latido de la fuente (solo para el panel)
  const recientes = {};   // activo -> tiempos de los cambios de precio del último minuto
  for (const a of ACTIVOS) velas[a] = [];
  let fuente = modo === 'sim' ? 'simulado' : 'coinbase';
  let ws = null, timers = [], tConexion = 0;

  function tick(a, p, t, f) {
    if (!(p > 0)) return;
    ultimo[a] = { p, t, fuente: f }; vivo[a] = t;
    const rr = recientes[a] = recientes[a] || []; rr.push(t); while (rr.length && rr[0] < t - 60e3) rr.shift();
    const m = Math.floor(t / 60e3) * 60e3, v = velas[a], u = v[v.length - 1];
    if (u && u.t === m) { u.h = Math.max(u.h, p); u.l = Math.min(u.l, p); u.c = p; }
    else if (!u || m > u.t) { v.push({ t: m, o: p, h: p, l: p, c: p }); if (v.length > MAX_VELAS) v.shift(); }
  }

  // Lectores de mensajes (exportados para probarlos con ejemplos de la documentación).
  function leerCoinbase(msg) {
    if (msg.type === 'heartbeat') { const a = ACTIVOS.find(k => PROD[k].cb === msg.product_id); if (a) latido[a] = ahora(); return null; }
    if (msg.type !== 'ticker') return null;
    const a = ACTIVOS.find(k => PROD[k].cb === msg.product_id);
    return a ? { a, p: Number(msg.price) } : null;
  }
  function leerKraken(msg) {
    if (msg.channel === 'heartbeat') { latido.kraken = ahora(); return []; }
    if (msg.channel !== 'ticker' || !Array.isArray(msg.data)) return [];
    return msg.data.map(d => ({ a: ACTIVOS.find(k => PROD[k].kr === d.symbol), p: Number(d.last) })).filter(x => x.a);
  }

  function conectar(nombre) {
    if (typeof WebSocket === 'undefined') { log('Este Node no trae WebSocket; uso consultas REST'); return sondeoRest(); }
    const url = nombre === 'coinbase' ? 'wss://ws-feed.exchange.coinbase.com' : 'wss://ws.kraken.com/v2';
    try { ws && ws.close(); } catch (e) {}
    ws = new WebSocket(url);
    fuente = nombre; tConexion = ahora();
    ws.onopen = () => {
      log('Conectado a ' + nombre);
      ws.send(JSON.stringify(nombre === 'coinbase'
        ? { type: 'subscribe', product_ids: ACTIVOS.map(a => PROD[a].cb), channels: ['ticker', 'heartbeat'] }
        : { method: 'subscribe', params: { channel: 'ticker', symbol: ACTIVOS.map(a => PROD[a].kr) } }));
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (nombre === 'coinbase') { const x = leerCoinbase(m); if (x) tick(x.a, x.p, ahora(), 'coinbase'); }
      else for (const x of leerKraken(m)) tick(x.a, x.p, ahora(), 'kraken');
    };
    ws.onclose = () => log('Se cerró ' + nombre);
    ws.onerror = () => log('Error en ' + nombre);
  }

  // Si BTC lleva 15 s sin precio, cambia de fuente.
  function vigilante() {
    if (ahora() - tConexion < 15e3) return;
    const u = ultimo.BTC;
    if (!u || ahora() - u.t > 15e3) {
      const otra = fuente === 'coinbase' ? 'kraken' : 'coinbase';
      log('Sin precio reciente de ' + fuente + ', paso a ' + otra);
      conectar(otra);
    }
  }

  function sondeoRest() {
    const t = setInterval(async () => {
      for (const a of ACTIVOS) {
        try {
          const r = await fetch('https://api.exchange.coinbase.com/products/' + PROD[a].cb + '/ticker');
          const j = await r.json(); tick(a, Number(j.price), ahora(), 'coinbase-rest');
        } catch (e) {}
      }
    }, 1000);
    timers.push(t);
  }

  async function historia() {
    for (const a of ACTIVOS) {
      try {
        const r = await fetch('https://api.exchange.coinbase.com/products/' + PROD[a].cb + '/candles?granularity=60');
        const arr = await r.json();
        if (Array.isArray(arr) && arr.length) {
          velas[a] = arr.map(x => ({ t: x[0] * 1000, l: x[1], h: x[2], o: x[3], c: x[4] })).sort((x, y) => x.t - y.t).slice(-MAX_VELAS);
          continue;
        }
      } catch (e) {}
      try {
        const r = await fetch('https://api.kraken.com/0/public/OHLC?pair=' + PROD[a].krRest + '&interval=1');
        const j = await r.json();
        const k = Object.keys(j.result || {}).find(x => x !== 'last');
        if (k) velas[a] = j.result[k].map(x => ({ t: x[0] * 1000, o: +x[1], h: +x[2], l: +x[3], c: +x[4] })).slice(-MAX_VELAS);
      } catch (e) { log('Sin historia para ' + a); }
    }
  }

  // Simulado: camino aleatorio con 4 cambios por segundo, para probar sin internet.
  function simular() {
    const base = { BTC: 91000, ORO: 2650 };
    const t0 = ahora();
    for (const a of ACTIVOS) {
      let p = base[a];
      for (let i = 300; i > 0; i--) { const t = t0 - i * 60e3; const o = p; p *= 1 + (Math.random() - 0.5) * 0.004; velas[a].push({ t: Math.floor(t / 60e3) * 60e3, o, h: Math.max(o, p) * 1.0005, l: Math.min(o, p) * 0.9995, c: p }); }
      ultimo[a] = { p, t: t0, fuente: 'simulado' };
    }
    timers.push(setInterval(() => { for (const a of ACTIVOS) tick(a, ultimo[a].p * (1 + (Math.random() - 0.5) * 0.0006), ahora(), 'simulado'); }, 250));
  }

  function iniciar() {
    if (modo === 'sim') return simular();
    if (modo === 'manual') return;   // las pruebas empujan precios con tick()
    historia().finally(() => { conectar('coinbase'); timers.push(setInterval(vigilante, 5e3)); });
  }
  function parar() { timers.forEach(clearInterval); try { ws && ws.close(); } catch (e) {} }

  return { iniciar, parar, tick, ultimo, velas, leerCoinbase, leerKraken, vivo, estado: () => ({ fuente, ultimo, vivo, latido, cambiosUltimoMinuto: Object.fromEntries(ACTIVOS.map(a => [a, (recientes[a] || []).filter(t => t >= ahora() - 60e3).length])) }) };
}

module.exports = { crearPrecios, PROD, ACTIVOS };
