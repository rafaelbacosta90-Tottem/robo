#!/bin/bash
# ============================================
# Setup Compras Bot no Oracle Cloud Free Tier
# Ubuntu 22.04/24.04 LTS - AMD x86_64 (1 GB RAM)
# ============================================

set -euo pipefail

# Cores
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log() { echo -e "${GREEN}[$(date '+%H:%M:%S')]${NC} $*"; }
warn() { echo -e "${YELLOW}[$(date '+%H:%M:%S')] AVISO:${NC} $*"; }
error() { echo -e "${RED}[$(date '+%H:%M:%S')] ERRO:${NC} $*"; }
info() { echo -e "${BLUE}[$(date '+%H:%M:%S')] INFO:${NC} $*"; }

# Verificar se é root
if [[ $EUID -eq 0 ]]; then
   error "Não execute como root! Rode como usuário ubuntu."
   exit 1
fi

PROJECT_DIR="$HOME/compras-bot"
REPO_URL="${REPO_URL:-}"  # Defina via: REPO_URL=git@github.com:user/repo.git ./setup.sh

log "=== Setup Compras Bot - Oracle Cloud Free Tier ==="
info "Diretório do projeto: $PROJECT_DIR"
info "Arquitetura: $(uname -m)"
info "RAM total: $(free -h | awk '/^Mem:/ {print $2}')"

# 1. Atualizar sistema
log "Atualizando sistema..."
sudo apt-get update -qq
sudo apt-get upgrade -y -qq

# 2. Instalar dependências básicas
log "Instalando dependências básicas..."
sudo apt-get install -y -qq \
    curl \
    wget \
    git \
    unzip \
    ca-certificates \
    gnupg \
    lsb-release \
    build-essential \
    python3

# 3. Instalar Node.js 20 LTS via NodeSource (mais rápido que nvm em script)
log "Instalando Node.js 20 LTS..."
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y -qq nodejs

# Verificar versões
log "Node.js: $(node --version)"
log "npm: $(npm --version)"

# 4. Configurar swap (essencial para 1GB RAM)
log "Configurando swap (2GB)..."
if ! swapon --show | grep -q '/swapfile'; then
    sudo fallocate -l 2G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
    sudo swapon /swapfile
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
    # Swappiness baixo para performance
    echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swap.conf
    sudo sysctl -p /etc/sysctl.d/99-swap.conf
else
    info "Swap já configurado"
fi

# 5. Instalar PM2 globalmente
log "Instalando PM2..."
sudo npm install -g pm2@latest

# Configurar PM2 startup
pm2 startup systemd -u ubuntu --hp /home/ubuntu
sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u ubuntu --hp /home/ubuntu

# 6. Clonar ou copiar projeto
if [[ -n "$REPO_URL" ]]; then
    log "Clonando repositório: $REPO_URL"
    if [[ -d "$PROJECT_DIR" ]]; then
        warn "Diretório já existe, atualizando..."
        cd "$PROJECT_DIR"
        git pull
    else
        git clone "$REPO_URL" "$PROJECT_DIR"
        cd "$PROJECT_DIR"
    fi
else
    log "Usando projeto local em $PROJECT_DIR"
    if [[ ! -d "$PROJECT_DIR" ]]; then
        error "Diretório $PROJECT_DIR não existe e REPO_URL não definida."
        error "Execute: REPO_URL=git@github.com:user/repo.git ./setup.sh"
        exit 1
    fi
    cd "$PROJECT_DIR"
fi

# 7. Instalar dependências do projeto
log "Instalando dependências do projeto..."
npm ci --production=false

# 8. Criar diretórios necessários
log "Criando diretórios..."
mkdir -p certificados logs data backups

# 9. Configurar certificado A1
log "Configurando certificado A1..."
if [[ ! -f "certificados/certificado.pfx" ]]; then
    warn "Certificado .pfx não encontrado em certificados/certificado.pfx"
    warn "Copie seu certificado A1 para: $PROJECT_DIR/certificados/certificado.pfx"
    warn "Exemplo: scp certificado.pfx ubuntu@$SERVER_IP:$PROJECT_DIR/certificados/"
fi

# 10. Configurar config.local.yaml
log "Configurando config.local.yaml..."
if [[ ! -f "config.local.yaml" ]]; then
    if [[ -f "config.local.yaml.example" ]]; then
        cp config.local.yaml.example config.local.yaml
        warn "Arquivo config.local.yaml criado a partir do exemplo."
        warn "EDITE config.local.yaml e preencha:"
        warn "  - certificate.password (senha do .pfx)"
        warn "  - certificate.subject_cnpj (CNPJ do certificado)"
        warn "  - security.session_secret (gere com: openssl rand -hex 32)"
    else
        error "config.local.yaml.example não encontrado!"
        exit 1
    fi
else
    info "config.local.yaml já existe"
fi

# 11. Gerar session secret se não tiver
if ! grep -q "session_secret:" config.local.yaml 2>/dev/null || grep -q "gere-uma-chave" config.local.yaml; then
    SECRET=$(openssl rand -hex 32)
    sed -i "s/session_secret:.*/session_secret: \"$SECRET\"/" config.local.yaml
    log "Session secret gerado automaticamente"
fi

# 12. Ajustar permissões
log "Ajustando permissões..."
chmod 600 certificados/*.pfx 2>/dev/null || true
chmod 600 config.local.yaml
chmod 700 certificados data backups logs

# 13. Testar build/inicialização
log "Testando inicialização..."
timeout 10 node src/index.js test-auth 2>&1 || {
    warn "Teste de autenticação falhou (esperado se certificado não configurado)"
}

# 14. Configurar PM2 com ecosystem
log "Configurando PM2..."
# Ajustar caminho no ecosystem.config.js
sed -i "s|/home/ubuntu/compras-bot|$PROJECT_DIR|g" ecosystem.config.js

# Iniciar com PM2
pm2 start ecosystem.config.js
pm2 save

# 15. Configurar firewall (UFW)
log "Configurando firewall..."
sudo ufw allow 22/tcp    # SSH
sudo ufw allow 3000/tcp  # Painel web
sudo ufw --force enable

# 16. Configurar logrotate para logs do PM2
log "Configurando logrotate..."
sudo tee /etc/logrotate.d/compras-bot > /dev/null <<EOF
$PROJECT_DIR/logs/*.log {
    daily
    rotate 30
    compress
    delaycompress
    missingok
    notifempty
    create 640 ubuntu ubuntu
}
$PROJECT_DIR/logs/audit/*.log {
    daily
    rotate 365
    compress
    delaycompress
    missingok
    notifempty
    create 640 ubuntu ubuntu
}
EOF

# 17. Configurar backup automático do banco (cron)
log "Configurando backup automático..."
(crontab -l 2>/dev/null | grep -v "compras-bot-backup"; echo "0 3 * * * $PROJECT_DIR/deploy/backup.sh >> $PROJECT_DIR/logs/backup.log 2>&1") | crontab -

# 18. Verificação final
log "=== Verificação Final ==="
info "PM2 Status:"
pm2 status

info "Portas abertas:"
sudo ufw status numbered

info "Swap:"
swapon --show

info "Memória:"
free -h

log "=== Setup Concluído! ==="
echo ""
echo "Próximos passos:"
echo "1. Edite config.local.yaml com seus dados:"
echo "   nano $PROJECT_DIR/config.local.yaml"
echo ""
echo "2. Coloque seu certificado .pfx em:"
echo "   $PROJECT_DIR/certificados/certificado.pfx"
echo ""
echo "3. Reinicie o bot:"
echo "   pm2 restart compras-bot"
echo ""
echo "4. Acesse o painel:"
echo "   http://$(curl -s ifconfig.me):3000"
echo ""
echo "Comandos úteis:"
echo "  pm2 logs compras-bot     # Ver logs"
echo "  pm2 monit                # Monitor recursos"
echo "  pm2 restart compras-bot  # Reiniciar"
echo "  pm2 stop compras-bot     # Parar"