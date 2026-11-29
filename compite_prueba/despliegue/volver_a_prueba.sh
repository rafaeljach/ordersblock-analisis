#!/usr/bin/env bash
# Compite y gana · volver al modo prueba (dinero ficticio). Como root:  bash despliegue/volver_a_prueba.sh
# El archivo real.json NO se borra ni se toca: si había dinero real, sigue ahí para cuando vuelvas a pasar a real.
set -euo pipefail
ENV=/etc/compite_prueba.env
[ "$(id -u)" = 0 ] || { echo "Ejecuta como root"; exit 1; }
cp -p "$ENV" "$ENV.antes_de_prueba.$(date +%Y%m%d%H%M%S)"
grep -v -E '^(DINERO|DATA)=' "$ENV" > "$ENV.nuevo"
printf 'DATA=/var/lib/compite_prueba/datos.json\n' >> "$ENV.nuevo"
chmod 600 "$ENV.nuevo"; mv "$ENV.nuevo" "$ENV"
systemctl restart compite-prueba
sleep 8
curl -s http://127.0.0.1:8095/api/salud; echo
