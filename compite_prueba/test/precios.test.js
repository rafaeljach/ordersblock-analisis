'use strict';
// Lectores de mensajes con los formatos de la documentación de Coinbase y Kraken.
const { crearPrecios } = require('../precios');
let ok = 0, mal = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) ok++; else { mal++; console.log('FALLA ' + n, JSON.stringify(a), JSON.stringify(b)); } };
let T = 1_800_000_000_000;
const P = crearPrecios({ modo: 'manual', ahora: () => T });
eq('coinbase ticker', P.leerCoinbase({ type: 'ticker', sequence: 1, product_id: 'BTC-USD', price: '91234.56', best_bid: '91234.5', best_ask: '91234.6', time: '2026-11-29T00:00:00Z' }), { a: 'BTC', p: 91234.56 });
eq('coinbase paxg', P.leerCoinbase({ type: 'ticker', product_id: 'PAXG-USD', price: '2650.1' }), { a: 'ORO', p: 2650.1 });
eq('coinbase otro producto', P.leerCoinbase({ type: 'ticker', product_id: 'ETH-USD', price: '3000' }), null);
eq('coinbase suscripción', P.leerCoinbase({ type: 'subscriptions', channels: [] }), null);
eq('kraken usa el medio compra/venta', P.leerKraken({ channel: 'ticker', type: 'update', data: [{ symbol: 'BTC/USD', bid: 91000, ask: 91002, last: 90990 }] }), [{ a: 'BTC', p: 91001 }]);
eq('kraken sin punta usa último', P.leerKraken({ channel: 'ticker', type: 'update', data: [{ symbol: 'PAXG/USD', last: 2651 }] }), [{ a: 'ORO', p: 2651 }]);
eq('kraken snapshot doble', P.leerKraken({ channel: 'ticker', type: 'snapshot', data: [{ symbol: 'PAXG/USD', last: 2651 }, { symbol: 'BTC/USD', last: 91001 }] }).length, 2);
eq('kraken ack', P.leerKraken({ method: 'subscribe', result: { channel: 'ticker' }, success: true }), []);
// velas de 1 minuto
P.tick('BTC', 100, T, 't'); P.tick('BTC', 105, T + 10e3, 't'); P.tick('BTC', 98, T + 20e3, 't'); P.tick('BTC', 101, T + 61e3, 't');
const v = P.velas.BTC; eq('2 velas', v.length, 2); eq('vela 1', [v[0].o, v[0].h, v[0].l, v[0].c], [100, 105, 98, 98]); eq('vela 2', v[1].o, 101);
// un latido no hace pasar por fresco un precio viejo
P.tick('ORO', 2650, T, 't'); T += 30e3;
P.leerCoinbase({ type: 'heartbeat', product_id: 'PAXG-USD', sequence: 9, last_trade_id: 1, time: 'x' });
eq('latido NO renueva el precio', P.vivo.ORO, T - 30e3); eq('latido registrado', P.estado().latido['coinbase:ORO'], T); eq('precio no cambia', P.ultimo.ORO.p, 2650);
const antes = P.vivo.BTC; T += 5e3; P.leerKraken({ channel: 'heartbeat' }); eq('latido kraken no marca activos', P.vivo.BTC, antes);
eq('cambios por minuto', P.estado().cambiosUltimoMinuto.BTC >= 0, true);
// Fuente principal por activo: oro en Kraken, BTC en Coinbase; la otra solo si la principal calla 15 s
{ let T2 = 1_900_000_000_000; const Q = crearPrecios({ modo: 'manual', ahora: () => T2 });
  Q.tick('ORO', 2650, T2, 'kraken'); Q.tick('ORO', 2700, T2 + 1000, 'coinbase'); eq('oro ignora coinbase si kraken vive', Q.ultimo.ORO.p, 2650);
  Q.tick('ORO', 2651, T2 + 20e3, 'coinbase'); eq('oro usa coinbase si kraken calla', [Q.ultimo.ORO.p, Q.ultimo.ORO.fuente], [2651, 'coinbase']);
  Q.tick('BTC', 90000, T2, 'coinbase'); Q.tick('BTC', 90500, T2 + 1000, 'kraken'); eq('btc ignora kraken si coinbase vive', Q.ultimo.BTC.p, 90000);
  Q.tick('BTC', 91000, T2, 'simulado'); eq('fuentes de prueba siempre cuentan', Q.ultimo.BTC.p, 91000); }
{ let T3 = 1_950_000_000_000; const Q = crearPrecios({ modo: 'manual', ahora: () => T3 });
  Q.tick('ORO', 2650, T3, 'kraken'); Q.tick('ORO', 2670, T3 + 20e3, 'coinbase'); eq('salto > 0.3 % al cambiar de fuente se descarta', Q.ultimo.ORO.p, 2650);
  Q.tick('ORO', 2652, T3 + 21e3, 'coinbase'); eq('cambio pequeño de fuente sí entra', Q.ultimo.ORO.p, 2652); }
{ let T4 = 1_960_000_000_000; const Q = crearPrecios({ modo: 'manual', ahora: () => T4 });
  Q.tick('BTC', 90000, T4, 'coinbase'); Q.tick('BTC', 90010, T4 + 20e3, 'kraken'); Q.tick('BTC', 90500, T4 + 25e3, 'coinbase');
  eq('el regreso de la principal siempre entra', [Q.ultimo.BTC.p, Q.ultimo.BTC.fuente], [90500, 'coinbase']); }
console.log('precios: ' + ok + ' bien, ' + mal + ' mal'); process.exit(mal ? 1 : 0);
