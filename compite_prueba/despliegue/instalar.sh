#!/usr/bin/env bash
# Compite y gana. Instala (o actualiza) el servicio aparte en el droplet. Empieza en modo prueba; a dinero real se pasa con pasar_a_real.sh.
# No toca ordersblock-analisis, el sensor, cloudflared ni nada de ordersblock.com.
# Uso (como root, desde la carpeta descargada):  bash despliegue/instalar.sh
set -euo pipefail
ORIGEN="$(cd "$(dirname "$0")/.." && pwd)"
DESTINO=/opt/compite_prueba
DATOS=/var/lib/compite_prueba
PUERTO=8095

[ "$(id -u)" = 0 ] || { echo "Ejecuta como root"; exit 1; }
command -v node >/dev/null || { echo "Falta Node.js 22 o superior. No instalo nada: avisa a Claude."; exit 1; }
MAYOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$MAYOR" -ge 22 ] || { echo "Node $(node -v) es viejo; hace falta 22 o superior. No instalo nada: avisa a Claude."; exit 1; }
if ! systemctl is-active --quiet compite-prueba && command -v ss >/dev/null && ss -ltn | grep -q ":$PUERTO "; then echo "El puerto $PUERTO ya está ocupado por otro programa. No instalo nada."; exit 1; fi

id compite >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin compite
mkdir -p "$DESTINO" "$DATOS"
cp "$ORIGEN"/reglas.js "$ORIGEN"/precios.js "$ORIGEN"/bots.js "$ORIGEN"/analizador.js "$ORIGEN"/cajero.js "$ORIGEN"/server.js "$DESTINO"/
mkdir -p "$DESTINO/public" && cp "$ORIGEN"/public/index.html "$DESTINO/public/"
chown -R root:root "$DESTINO"; chown -R compite:compite "$DATOS"; chmod 700 "$DATOS"

if [ ! -f /etc/compite_prueba.env ]; then
  if [ -t 0 ]; then
    read -rsp "Escribe la clave de administrador de la prueba (no se muestra): " CLAVE; echo
    [ ${#CLAVE} -ge 12 ] || { echo "La clave debe tener al menos 12 caracteres"; exit 1; }
  else
    # Sin teclado (p. ej. lo corre Claude Code): clave al azar que NO se muestra en pantalla.
    CLAVE=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 24)
    echo "Clave de administrador generada al azar y guardada en /etc/compite_prueba.env (solo root la puede leer). No se muestra aquí."
  fi
  umask 077
  printf 'ADMIN_KEY=%s\nPORT=%s\nHOST=127.0.0.1\nDATA=%s/datos.json\nFEED=real\n' "$CLAVE" "$PUERTO" "$DATOS" > /etc/compite_prueba.env
fi

cat > /etc/systemd/system/compite-prueba.service <<UNIT
[Unit]
Description=Compite y gana
After=network-online.target
Wants=network-online.target

[Service]
User=compite
EnvironmentFile=/etc/compite_prueba.env
ExecStart=$(command -v node) $DESTINO/server.js
Restart=always
RestartSec=3
MemoryMax=256M
CPUQuota=50%
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATOS

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable compite-prueba
systemctl restart compite-prueba   # en una actualización, carga la versión nueva
sleep 20
echo "--- Estado ---"
systemctl --no-pager --lines=8 status compite-prueba || true
echo "--- Salud (debe decir version v6, el modo de dinero y precios de BTC y ORO) ---"
curl -s "http://127.0.0.1:$PUERTO/api/salud"; echo
