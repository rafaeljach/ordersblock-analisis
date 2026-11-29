# Compite y gana · prueba con dinero ficticio

Servicio aparte para probar la sección con varias personas. No usa Cloudflare Workers ni toca ordersblock.com, el analizador ni el sensor.

- **Gráfico:** cada celular recibe el precio directo de Coinbase (Kraken de respaldo) y la vela se mueve cada 0.5 segundos. Si el exchange no abre en ese celular, usa el precio que manda el servidor.
- **Operaciones:** hasta 3 por partida, que pueden estar abiertas a la vez, con 5 minutos entre aperturas. Cada una usa el 50, 75 o 100 % del saldo libre.
- **Partidas:** las maneja `server.js` (Node 22, sin dependencias) en el puerto 8095, solo en el propio droplet (127.0.0.1).
- **Dinero:** cada probador arranca con 50 USD de prueba. No hay depósitos ni retiros reales.

## Instalar en el droplet

1. Copiar la carpeta al droplet y, como root: `bash despliegue/instalar.sh`
2. Pide la clave de administrador (mínimo 12 caracteres). Se guarda en `/etc/compite_prueba.env` y nunca en el código.
3. Al final muestra `/api/salud`: debe decir fuente `coinbase` (o `kraken`) con precio de BTC y ORO.

Quitarlo: `bash despliegue/desinstalar.sh` (agrega `--borrar-datos` para borrar también las partidas).

## Abrirlo a los probadores

`bash despliegue/publicar.sh` agrega `compite.ordersblock.com → http://127.0.0.1:8095` al túnel de Cloudflare del droplet:

- Hace copia de seguridad de la configuración y la valida antes de reiniciar el túnel.
- Comprueba que `analisis.ordersblock.com` siga respondiendo igual; si no, deshace el cambio solo.
- El reinicio del túnel corta el analizador unos segundos.
- Si el túnel se administra desde el panel de Cloudflare, no toca nada y explica cómo hacerlo desde el celular.

## Administración

Abre `https://<dirección>/#admin` y escribe la clave. Ahí se ve:

- el cuadre contable;
- los ingresos nacionales e internacionales;
- las advertencias aceptadas;
- el estado de los precios, incluidos los cambios por minuto del oro;
- el selector de duración de partida (5, 10, 15 o 30 minutos) para pruebas rápidas.

## Pruebas

```
node test/reglas.test.js
node test/precios.test.js
node test/servidor.test.js
CARGA_S=120 node test/carga.test.js
python3 test/navegador.py
```
