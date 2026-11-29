#!/usr/bin/env bash
# Compite y gana · pasar a DINERO REAL. Como root:  bash despliegue/pasar_a_real.sh
# - Los datos de la prueba (saldos ficticios) se quedan en datos.json y NO pasan al modo real: el modo real empieza en un archivo
#   nuevo, real.json, sin usuarios ni saldos. Así nunca se mezcla un dólar ficticio con uno real.
# - La billetera de depósitos se pone después desde el panel (#admin → Cajero). Mientras no la pongas, el cajero dice
#   "Los depósitos todavía no están habilitados" y nadie puede depositar.
# - No toca ordersblock-analisis, el sensor, cloudflared, la billetera ni nada de ordersblock.com.
set -euo pipefail
ENV=/etc/compite_prueba.env
DATOS=/var/lib/compite_prueba
[ "$(id -u)" = 0 ] || { echo "Ejecuta como root"; exit 1; }
[ -f "$ENV" ] || { echo "No encuentro $ENV: primero corre despliegue/instalar.sh"; exit 1; }
[ -f /opt/compite_prueba/cajero.js ] || { echo "La versión instalada no tiene cajero: primero corre despliegue/instalar.sh con la versión nueva"; exit 1; }
cp -p "$ENV" "$ENV.antes_de_real.$(date +%Y%m%d%H%M%S)"
[ -f "$DATOS/datos.json" ] && cp -p "$DATOS/datos.json" "$DATOS/datos_prueba_final.$(date +%Y%m%d%H%M%S).json"
grep -v -E '^(DINERO|DATA)=' "$ENV" > "$ENV.nuevo"
printf 'DINERO=real\nDATA=%s/real.json\n' "$DATOS" >> "$ENV.nuevo"
chmod 600 "$ENV.nuevo"; mv "$ENV.nuevo" "$ENV"
systemctl restart compite-prueba
sleep 8
echo "--- Salud (debe decir \"dinero\":\"real\") ---"
curl -s http://127.0.0.1:8095/api/salud; echo
echo "Listo. Ahora entra al panel (#admin), sección Cajero, y pon la billetera NUEVA de depósitos de Compite y gana."
