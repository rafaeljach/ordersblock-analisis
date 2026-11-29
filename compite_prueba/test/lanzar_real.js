'use strict';
// Servidor con DINERO=real para la prueba de navegador. La cadena es simulada: un hash 0x…<12 cifras hex> "transfiere" ese número de
// micro-USDT a la billetera de depósitos (así la prueba fabrica el hash del monto exacto). Nunca se usa fuera de las pruebas.
const { crearServidor } = require('../server');
const t0 = Date.now();
const ahora = () => Date.parse('2026-11-30T17:00:00Z') + (Date.now() - t0);
const cadena = { async leer(h, destinos) { return { ok: true, confirmaciones: 40, horaBloque: ahora() + 30e3, pagos: [{ token: 'USDT', de: '0x' + '01'.repeat(20), a: [].concat(destinos)[0], micro: parseInt(h.slice(-12), 16) }] }; } };
const s = crearServidor({ modoPrecios: 'sim', dinero: 'real', cadena, ahora, archivo: process.env.DATA, adminKey: 'clave-nav', log: m => console.log(m), nBots: 2, apiKeyAnalizador: '' });
s.aplicarDuracion(5);
s.iniciar(Number(process.env.PORT || 8198));
