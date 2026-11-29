#!/usr/bin/env bash
# Quita la prueba de Compite y gana. Conserva los datos en /var/lib/compite_prueba salvo que pases --borrar-datos.
set -euo pipefail
systemctl disable --now compite-prueba 2>/dev/null || true
rm -f /etc/systemd/system/compite-prueba.service && systemctl daemon-reload
rm -rf /opt/compite_prueba
[ "${1:-}" = "--borrar-datos" ] && rm -rf /var/lib/compite_prueba /etc/compite_prueba.env
echo "Listo"
