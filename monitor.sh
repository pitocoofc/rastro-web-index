#!/bin/bash
# Acompanha o crawler: a cada ~4 min imprime um resumo curto.
# Uso: ./monitor.sh [segundos]
cd "$(dirname "$0")"
ESPERA="${1:-240}"
sleep "$ESPERA"
echo "== $(date -u +%H:%M:%S) UTC"
VIVO=$(powershell.exe -NoProfile -Command '(Get-Process node -ErrorAction SilentlyContinue | Measure-Object).Count' 2>/dev/null | tr -d '\r\n ')
[ "${VIVO:-0}" = "0" ] && echo "NENHUM PROCESSO node ATIVO"
grep -a 'modo acrescentar' crawler.log | head -n 1 | cut -c1-200
P=$(grep -a 'progresso:' crawler.log | tail -n 1)
if [ -n "$P" ]; then echo "$P" | cut -c1-240; else echo "sem linha de progresso ainda"; fi
tail -n 2 crawler.log | cut -c1-300
df -m . | tail -n 1 | awk '{printf "disco livre MB=%s\n", $4}'
ls -la estado.json 2>/dev/null | awk '{printf "estado MB=%d\n", $5/1048576}'
powershell.exe -NoProfile -Command 'Get-Process node -ErrorAction SilentlyContinue | ForEach-Object { "node PID=" + $_.Id + " MB=" + [math]::Round($_.WS/1MB) + " CPU_s=" + [math]::Round($_.CPU) }' 2>/dev/null
