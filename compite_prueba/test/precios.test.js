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
eq('kraken update', P.leerKraken({ channel: 'ticker', type: 'update', data: [{ symbol: 'BTC/USD', bid: 91000, ask: 91001, last: 91000.5 }] }), [{ a: 'BTC', p: 91000.5 }]);
eq('kraken snapshot doble', P.leerKraken({ channel: 'ticker', type: 'snapshot', data: [{ symbol: 'PAXG/USD', last: 2651 }, { symbol: 'BTC/USD', last: 91001 }] }).length, 2);
eq('kraken ack', P.leerKraken({ method: 'subscribe', result: { channel: 'ticker' }, success: true }), []);
// velas de 1 minuto
P.tick('BTC', 100, T, 't'); P.tick('BTC', 105, T + 10e3, 't'); P.tick('BTC', 98, T + 20e3, 't'); P.tick('BTC', 101, T + 61e3, 't');
const v = P.velas.BTC; eq('2 velas', v.length, 2); eq('vela 1', [v[0].o, v[0].h, v[0].l, v[0].c], [100, 105, 98, 98]); eq('vela 2', v[1].o, 101);
// un latido no hace pasar por fresco un precio viejo
P.tick('ORO', 2650, T, 't'); T += 30e3;
P.leerCoinbase({ type: 'heartbeat', product_id: 'PAXG-USD', sequence: 9, last_trade_id: 1, time: 'x' });
eq('latido NO renueva el precio', P.vivo.ORO, T - 30e3); eq('latido registrado', P.estado().latido.ORO, T); eq('precio no cambia', P.ultimo.ORO.p, 2650);
const antes = P.vivo.BTC; T += 5e3; P.leerKraken({ channel: 'heartbeat' }); eq('latido kraken no marca activos', P.vivo.BTC, antes);
eq('cambios por minuto', P.estado().cambiosUltimoMinuto.BTC >= 0, true);
console.log('precios: ' + ok + ' bien, ' + mal + ' mal'); process.exit(mal ? 1 : 0);
