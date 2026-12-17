#!/bin/bash
# Backup automático do banco de dados e logs de auditoria
# Executado via cron diariamente às 3h

set -euo pipefail

PROJECT_DIR="$HOME/compras-bot"
BACKUP_DIR="$PROJECT_DIR/backups"
DATE=$(date '+%Y-%m-%d_%H-%M-%S')
RETENTION_DAYS=30

mkdir -p "$BACKUP_DIR"

log() { echo "[$(date '+%H:%M:%S')] $*"; }

log "Iniciando backup..."

# 1. Backup do banco SQLite
if [[ -f "$PROJECT_DIR/data/compras-bot.db" ]]; then
    log "Fazendo backup do banco..."
    sqlite3 "$PROJECT_DIR/data/compras-bot.db" ".backup '$BACKUP_DIR/db_$DATE.sqlite'"
    gzip "$BACKUP_DIR/db_$DATE.sqlite"
    log "Banco backupado: db_$DATE.sqlite.gz"
fi

# 2. Backup dos logs de auditoria (últimos 7 dias)
log "Compactando logs de auditoria..."
find "$PROJECT_DIR/logs/audit" -name "*.log" -mtime -7 -exec gzip -k {} \;

# 3. Backup da configuração (sem segredos)
log "Backup da configuração..."
cp "$PROJECT_DIR/config.yaml" "$BACKUP_DIR/config_$DATE.yaml"
# Config local sem segredos
grep -v -E "(password|secret|token|totp)" "$PROJECT_DIR/config.local.yaml" > "$BACKUP_DIR/config.local_$DATE.yaml" 2>/dev/null || true

# 4. Limpeza de backups antigos
log "Limpando backups antigos (> $RETENTION_DAYS dias)..."
find "$BACKUP_DIR" -name "*.gz" -mtime +$RETENTION_DAYS -delete
find "$BACKUP_DIR" -name "*.sqlite" -mtime +$RETENTION_DAYS -delete
find "$BACKUP_DIR" -name "*.yaml" -mtime +$RETENTION_DAYS -delete

# 5. Verificar espaço em disco
DISK_USAGE=$(df -h "$PROJECT_DIR" | awk 'NR==2 {print $5}' | sed 's/%//')
if [[ $DISK_USAGE -gt 80 ]]; then
    log "ALERTA: Uso de disco em ${DISK_USAGE}%"
fi

log "Backup concluído. Espaço usado: $(du -sh $BACKUP_DIR | cut -f1)"