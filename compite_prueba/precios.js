'use strict';
// Precios del servidor: Coinbase y Kraken por WebSocket, simulado (pruebas).
// Este es el precio que cuenta para las órdenes. El gráfico del jugador va directo al exchange.

const PROD = {
  BTC: { cb: 'BTC-USD', kr: 'BTC/USD', krRest: 'XBTUSD' },
  ORO: { cb: 'PAXG-USD', kr: 'PAXG/USD', krRest: 'PAXGUSD' },
};
const ACTIVOS = Object.keys(PROD);
const MAX_VELAS = 600;

// Fuente principal por activo: BTC en Coinbase (opera a cada segundo); oro (PAXG) en Kraken con el disparador
// "bbo", que manda precio con cada cambio de compra/venta y no solo con operaciones (en Coinbase PAXG casi no se mueve).
// La otra fuente solo cuenta si la principal lleva 15 s callada.
const PRIMARIA = { BTC: 'coinbase', ORO: 'kraken' };

function crearPrecios({ modo = 'real', log = () => {}, ahora = () => Date.now() } = {}) {
  const ultimo = {};      // activo -> {p, t, fuente}
  const velas = {};       // activo -> [{t,o,h,l,c}] de 1 minuto
  const vivo = {};        // activo -> último precio real recibido de ese activo (los latidos NO lo renuevan)
  const latido = {};      // fuente/activo -> último latido (solo para el panel)
  const recientes = {};   // activo -> tiempos de los cambios de precio del último minuto
  const porFuente = {};   // activo -> {fuente: último tick}
  for (const a of ACTIVOS) velas[a] = [];
  const ws = {}, ultimoMsg = {};
  let timers = [];

  function tick(a, p, t, f) {
    if (!(p > 0)) return;
    const pf = (porFuente[a] = porFuente[a] || {});
    pf[f] = t;
    const exchange = f === 'coinbase' || f === 'kraken';
    if (exchange && f !== PRIMARIA[a] && t - (pf[PRIMARIA[a]] || 0) < 15e3) return;   // manda la principal
    // Al pasar a la fuente de respaldo, un salto de más de 0.3 % frente al último precio reciente se descarta
    // (el regreso de la principal siempre se acepta)
    // (con x30 un salto así podría liquidar a alguien sin que el mercado se haya movido).
    const prev = ultimo[a];
    if (exchange && f !== PRIMARIA[a] && prev && prev.fuente !== f && t - prev.t < 60e3 && Math.abs(p / prev.p - 1) > 0.003) { log('Salto de ' + prev.fuente + ' a ' + f + ' en ' + a + ' descartado'); return; }
    ultimo[a] = { p, t, fuente: f }; vivo[a] = t;
    const rr = recientes[a] = recientes[a] || []; rr.push(t); while (rr.length && rr[0] < t - 60e3) rr.shift();
    const m = Math.floor(t / 60e3) * 60e3, v = velas[a], u = v[v.length - 1];
    if (u && u.t === m) { u.h = Math.max(u.h, p); u.l = Math.min(u.l, p); u.c = p; }
    else if (!u || m > u.t) { v.push({ t: m, o: p, h: p, l: p, c: p }); if (v.length > MAX_VELAS) v.shift(); }
  }

  // Lectores de mensajes (exportados para probarlos con ejemplos de la documentación).
  function leerCoinbase(msg) {
    if (msg.type === 'heartbeat') { const a = ACTIVOS.find(k => PROD[k].cb === msg.product_id); if (a) latido['coinbase:' + a] = ahora(); return null; }
    if (msg.type !== 'ticker') return null;
    const a = ACTIVOS.find(k => PROD[k].cb === msg.product_id);
    return a ? { a, p: Number(msg.price) } : null;
  }
  function leerKraken(msg) {
    if (msg.channel === 'heartbeat') { latido.kraken = ahora(); return []; }
    if (msg.channel !== 'ticker' || !Array.isArray(msg.data)) return [];
    // Precio medio entre compra y venta (se mueve con cada cambio de la punta); si no viene, el último operado.
    return msg.data.map(d => {
      const bid = Number(d.bid), ask = Number(d.ask);
      return { a: ACTIVOS.find(k => PROD[k].kr === d.symbol), p: bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(d.last) };
    }).filter(x => x.a && x.p > 0);
  }

  function conectar(nombre) {
    if (typeof WebSocket === 'undefined') { log('Este Node no trae WebSocket; uso consultas REST'); return sondeoRest(); }
    const url = nombre === 'coinbase' ? 'wss://ws-feed.exchange.coinbase.com' : 'wss://ws.kraken.com/v2';
    try { ws[nombre] && ws[nombre].close(); } catch (e) {}
    const w = ws[nombre] = new WebSocket(url);
    ultimoMsg[nombre] = ahora();
    w.onopen = () => {
      log('Conectado a ' + nombre);
      w.send(JSON.stringify(nombre === 'coinbase'
        ? { type: 'subscribe', product_ids: ACTIVOS.map(a => PROD[a].cb), channels: ['ticker', 'heartbeat'] }
        : { method: 'subscribe', params: { channel: 'ticker', symbol: ACTIVOS.map(a => PROD[a].kr), event_trigger: 'bbo' } }));
    };
    w.onmessage = ev => {
      ultimoMsg[nombre] = ahora();
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (nombre === 'coinbase') { const x = leerCoinbase(m); if (x) tick(x.a, x.p, ahora(), 'coinbase'); }
      else for (const x of leerKraken(m)) tick(x.a, x.p, ahora(), 'kraken');
    };
    w.onclose = () => { if (ws[nombre] === w) { log('Se cerró ' + nombre + '; reconecto en 3 s'); setTimeout(() => { if (ws[nombre] === w) conectar(nombre); }, 3000); } };
    w.onerror = () => log('Error en ' + nombre);
  }

  // Si una conexión lleva 30 s sin ningún mensaje, se rehace.
  function vigilante() {
    for (const n of ['coinbase', 'kraken']) if (ws[n] && ahora() - (ultimoMsg[n] || 0) > 30e3) { log('Sin mensajes de ' + n + ', reconecto'); conectar(n); }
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
    const deCoinbase = async a => {
      const arr = await (await fetch('https://api.exchange.coinbase.com/products/' + PROD[a].cb + '/candles?granularity=60')).json();
      return Array.isArray(arr) && arr.length ? arr.map(x => ({ t: x[0] * 1000, l: x[1], h: x[2], o: x[3], c: x[4] })).sort((x, y) => x.t - y.t) : null;
    };
    const deKraken = async a => {
      const j = await (await fetch('https://api.kraken.com/0/public/OHLC?pair=' + PROD[a].krRest + '&interval=1')).json();
      const k = Object.keys(j.result || {}).find(x => x !== 'last');
      return k ? j.result[k].map(x => ({ t: x[0] * 1000, o: +x[1], h: +x[2], l: +x[3], c: +x[4] })) : null;
    };
    for (const a of ACTIVOS) {
      const orden = PRIMARIA[a] === 'kraken' ? [deKraken, deCoinbase] : [deCoinbase, deKraken];
      for (const f of orden) { try { const v = await f(a); if (v && v.length) { velas[a] = v.slice(-MAX_VELAS); break; } } catch (e) {} }
      if (!velas[a].length) log('Sin historia para ' + a);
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
    historia().finally(() => { conectar('coinbase'); conectar('kraken'); timers.push(setInterval(vigilante, 5e3)); });
  }
  function parar() { timers.forEach(clearInterval); for (const n of Object.keys(ws)) { const w = ws[n]; ws[n] = null; try { w && w.close(); } catch (e) {} } }

  return { iniciar, parar, tick, ultimo, velas, leerCoinbase, leerKraken, vivo, estado: () => ({ fuentes: PRIMARIA, ultimo, vivo, latido, cambiosUltimoMinuto: Object.fromEntries(ACTIVOS.map(a => [a, (recientes[a] || []).filter(t => t >= ahora() - 60e3).length])) }) };
}

module.exports = { crearPrecios, PROD, ACTIVOS };
