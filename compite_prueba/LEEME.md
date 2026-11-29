# Compite y gana

Servicio aparte en el droplet. No usa Cloudflare Workers ni toca ordersblock.com, el analizador, el sensor ni la billetera de OrdersBlock. Tiene su propia billetera de depósitos y su propia contabilidad.

- **Gráfico:** cada celular recibe el precio directo de Coinbase (BTC) y Kraken (oro); si el exchange no abre en ese celular, usa el precio que manda el servidor.
- **Partidas:** 2 o 3 personas, 5 USD de inscripción, 30 minutos. Operaciones ilimitadas, hasta 3 abiertas a la vez. Las maneja `server.js` (Node 22, sin dependencias) en el puerto 8095, solo en el propio droplet (127.0.0.1).
- **Sala con dinero:** solo personas. Nunca entra un bot.
- **Práctica:** gratis y sin premio, con bots marcados "(bot)" si esperas solo 15 segundos. Para entrar hay que tener al menos 5 USD de saldo disponible (variable `MIN_PRACTICA`). No toca el saldo ni el libro.
- **Cuentas:** alias, correo y contraseña (se guarda solo su huella scrypt). Con el correo se entra desde otro teléfono; entrar cierra la sesión anterior. Si alguien olvida la contraseña, escribe a soporte; Rafael verifica que es la persona y le da una **contraseña temporal** desde el panel (Personas → Contraseña temporal), que la persona cambia en el cajero. Por seguridad, tras una contraseña temporal los retiros esperan 48 horas.

## Modos de dinero

- **Prueba** (por defecto): cada cuenta nueva arranca con 50 USD ficticios; el panel puede recargar +50.
- **Real** (`DINERO=real`): nadie arranca con saldo; el saldo entra solo por el cajero y el panel no recarga. El cajero solo existe en este modo. El servidor se niega a arrancar en real sobre un archivo de la prueba.

### Cajero (modo real, red Polygon)

1. **Depósito:** el jugador pide un depósito de un monto entero (1 a 2.000 USD). El servidor le asigna centavos propios (p. ej. 10.37) que ningún otro depósito abierto o vencido en las últimas 24 horas tiene; el pedido vale 3 horas. El jugador envía exactamente ese monto en USDT o USDC por Polygon y pega el hash. El servidor lee la transacción en la red (30 confirmaciones y la hora del bloque) y acredita solo si el monto coincide con uno de **sus** depósitos, pedido **al menos 10 segundos antes** de que el pago entrara a la red (así nadie lo pide mirando la cadena). Si alguien pega el hash del depósito de otra persona, recibe "no corresponde a ninguno de tus depósitos" y no queda nada a su nombre.
2. **Monto que no es de nadie** (el exchange descontó comisión, o pagó sin pedir): el dinero no se pierde. Queda en **revisión manual** en el panel, con la dirección que lo envió y quién más pegó el hash. Antes de acreditar, revisa en Polygonscan quién lo envió: "Acreditar" se lo da a quien pegó el hash.
3. **Otra red** (Tron, BNB, Ethereum) u otra moneda (POL): no se acredita sola. El jugador escribe a soporte (Telegram @CaribbeanCBS) con el hash.
4. **Retiro:** mínimo 0.5 USD, comisión de envío 0.4 USD. La primera vez se piden nombre, documento y país. El saldo sale al pedir el retiro. Rafael paga desde su billetera y marca **Pagado** con el hash, o **Rechazar** con motivo (el dinero vuelve). Cambiar la billetera de retiro bloquea los retiros 48 horas.
5. **Billetera de depósitos:** se pone desde el panel (o con la variable opcional `BILLETERA_DEPOSITOS` la primera vez). Si se cambia, las 5 anteriores se siguen leyendo: lo que alguien envió a la vieja con un depósito pedido allí se acredita igual.
6. **Nodos de Polygon:** por defecto `polygon-bor-rpc.publicnode.com` y `polygon-rpc.com` (gratis). Se cambian con `POLYGON_RPC=url1,url2`.

## Instalar o actualizar (como root)

```
cd /root/compite_src && git pull -q && bash compite_prueba/despliegue/instalar.sh < /dev/null
```

Actualizar reinicia el servicio y anula las partidas en curso, devolviendo las inscripciones.

## Pasar a dinero real (como root)

```
bash compite_prueba/despliegue/pasar_a_real.sh
```

- Los saldos ficticios de la prueba se quedan en `datos.json` y **no** pasan al modo real. El modo real empieza en `real.json`, vacío.
- Después, en el panel (`#admin` → Cajero), pon la billetera **nueva** de depósitos de Compite y gana. Mientras no la pongas, nadie puede depositar.
- Para volver a la prueba: `bash compite_prueba/despliegue/volver_a_prueba.sh`. El archivo `real.json` no se toca.

## Datos y copias

Cada cambio se guarda en disco con fsync. Cada movimiento de dinero (depósito, retiro, pago) se guarda al instante. Al lado queda una copia por día (`real.json.AAAA-MM-DD`, las últimas 30).

## Administración

Abre `https://compite.ordersblock.com/#admin` y escribe la clave. Ahí están:

- el cajero: billetera de depósitos, retiros por pagar con los datos de identidad, depósitos en revisión y últimos depósitos;
- el cuadre contable;
- los ingresos nacionales e internacionales, con la comisión de retiro por país;
- el libro (CSV) para el contador;
- la sala, los bots (solo práctica), la duración y las advertencias aceptadas.

## Pruebas

```
node test/reglas.test.js
node test/precios.test.js
node test/servidor.test.js
node test/cajero.test.js
node test/bots.test.js
CARGA_S=120 node test/carga.test.js
python3 test/navegador.py
python3 test/navegador_real.py
```
