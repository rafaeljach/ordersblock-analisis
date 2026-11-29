'use strict';
// Lanza el servidor para la prueba de navegador. VELOC acelera el reloj del servidor.
const { crearServidor } = require('../server');
const V = Number(process.env.VELOC || 1), t0 = Date.now();
const s = crearServidor({ modoPrecios: 'sim', ahora: () => Date.parse('2026-11-30T17:00:00Z') + (Date.now() - t0) * V, archivo: process.env.DATA, adminKey: 'clave-nav', frescoMs: 5e3 * V, log: m => console.log(m) });
s.aplicarDuracion(Number(process.env.MIN || 5));
s.iniciar(Number(process.env.PORT || 8199));
