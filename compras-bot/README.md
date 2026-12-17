# Compras Bot v2.0

Robô de lances profissional para **Compras.gov.br / ComprasNet** — arquitetura leve, HTTP direto + Certificado Digital A1 (mTLS), pronto para Oracle Cloud Free Tier (1 GB RAM, AMD x86_64).

## 🎯 Características

| Recurso | Descrição |
|---------|-----------|
| **Zero Navegador** | Sem Playwright/Puppeteer/Chromium — apenas requisições HTTP (axios) |
| **Autenticação mTLS** | Certificado Digital A1 (.pfx) — mais estável que Gov.br |
| **Fallback Gov.br** | Suporte a Bearer Token / Cookies de sessão (se necessário) |
| **Estratégias Pluggables** | Decremento Mínimo, Lance Alvo, Competitiva, Baseada em Tempo |
| **Painel Web + API** | Express + WebSocket (SSE) — HTML/JS puro, sem build |
| **Tempo Real** | WebSocket para acompanhar lances ao vivo |
| **Pronto para PM2** | `ecosystem.config.js` com limite de memória (350MB) |
| **Auditoria** | Logs estruturados JSON (compliance) |
| **Leve** | ~50MB RAM base, <1% CPU ocioso |

## 📋 Requisitos

- **VPS**: Ubuntu 22.04/24.04 LTS (AMD x86_64)
- **RAM**: Mínimo 1 GB (Oracle Cloud Free Tier)
- **Certificado Digital A1** (.pfx) — **obrigatório** para produção
- **Node.js 20+** (LTS)

## 🚀 Deploy Rápido (Oracle Cloud)

```bash
# 1. Criar instância Ubuntu 22.04 (Free Tier - 1 GB RAM, 2 vCPUs AMD)
# 2. Conectar via SSH
ssh ubuntu@SEU_IP

# 3. Clonar e configurar (uma linha)
REPO_URL=https://github.com/seu-usuario/compras-bot.git bash <(curl -s https://raw.githubusercontent.com/seu-usuario/compras-bot/main/deploy/setup-oracle-cloud.sh)

# 4. Editar configuração
nano ~/compras-bot/config.local.yaml

# 5. Colocar certificado .pfx
scp seu-certificado.pfx ubuntu@SEU_IP:~/compras-bot/certificados/

# 6. Reiniciar
pm2 restart compras-bot

# 7. Acessar painel
# http://SEU_IP:3000
```

## ⚙️ Configuração

### 1. Certificado Digital A1 (`.pfx`)

Coloque em `certificados/certificado.pfx` e configure em `config.local.yaml`:

```yaml
certificate:
  path: "./certificados/certificado.pfx"
  password: "sua-senha"           # Ou use env var CERT_PASSWORD
  subject_cnpj: "00.000.000/0000-00"
```

### 2. Variáveis de Ambiente (Recomendado para Segredos)

```bash
# ~/.bashrc ou systemd environment
export CERT_PASSWORD="sua-senha-do-certificado"
export SESSION_SECRET="$(openssl rand -hex 32)"
export WEBHOOK_URL="https://seu-webhook.com/endpoint"
```

### 3. Estratégias de Lance

Configure em `config.yaml` ou `config.local.yaml`:

```yaml
strategies:
  default: "minimum_decrement"  # Estratégia padrão

  minimum_decrement:
    enabled: true
    fixed_decrement_cents: 1        # R$ 0,01
    percentage_decrement: null      # ou 0.5 para 0,5%
    absolute_minimum: null          # piso absoluto (centavos)

  target_bid:
    enabled: true
    targets: {}                     # { "itemId": 10000, "default": 50000 }
    safety_margin_cents: 0
    step_decrement_cents: 1

  competitive:
    enabled: true
    react_to_competitors: true
    reaction_margin_cents: 1
    max_reactions_per_minute: 10

  time_based:
    enabled: true
    schedule: "0 9 * * 1-5"         # Cron: 9h seg-sex
    strategy: "minimum_decrement"
```

### 4. Filtros de Monitoramento

```yaml
monitoring:
  check_interval_ms: 60000
  filters:
    uasgs: ["123456", "789012"]     # UASGs específicas
    modalities:
      - "pregao_eletronico_srp"
      - "pregao_eletronico"
      - "dispensa_eletronica"
      - "concorrencia_eletronica"
    keywords: ["informatica", "software", "licenca"]
    min_estimated_value_cents: 100000   # R$ 1.000,00
    max_estimated_value_cents: null
    status: ["aberta", "em_andamento"]
  auto_enroll: false
```

## 🎮 Uso

### Painel Web

Acesse `http://SEU_IP:3000` para:
- Ver pregões monitorados em tempo real
- Adicionar/remover pregões manualmente
- Forçar lances em itens específicos
- Acompanhar logs ao vivo
- Ver status do certificado

### API REST

```bash
# Status
curl http://localhost:3000/api/status

# Adicionar pregão
curl -X POST http://localhost:3000/api/biddings \
  -H "Content-Type: application/json" \
  -d '{"biddingId": "123456789", "strategy": "target_bid", "strategyConfig": {"targets": {"1": 50000}}}'

# Forçar lance
curl -X POST http://localhost:3000/api/biddings/123456789/items/1/bid

# Remover pregão
curl -X DELETE http://localhost:3000/api/biddings/123456789 \
  -H "Content-Type: application/json" \
  -d '{"reason": "Encerrado manualmente"}'

# Testar autenticação
curl -X POST http://localhost:3000/api/auth/test

# Ver certificado
curl http://localhost:3000/api/certificate
```

### WebSocket (Tempo Real)

```javascript
const ws = new WebSocket('ws://localhost:3000/ws');
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  console.log(msg.type, msg.data);
  // bid_placed, bidding_enrolled, bidding_stopped, error, started, stopped
};
```

### CLI

```bash
# Iniciar (produção)
npm start

# Desenvolvimento (auto-reload)
npm run dev

# Testar autenticação
npm run dev -- test-auth

# Discover pregões (teste)
npm run dev -- discover

# Ver configuração
npm run dev -- config
```

## 📁 Estrutura do Projeto

```
compras-bot/
├── src/
│   ├── index.js              # Entry point
│   ├── config/index.js       # Config loader (YAML + env vars)
│   ├── utils/logger.js       # Winston + DailyRotate + Audit
│   ├── auth/
│   │   ├── index.js          # Auth factory (certificado | govbr)
│   │   ├── certificate.js    # mTLS com node-forge
│   │   └── govbr.js          # Fallback Gov.br (Bearer/Cookies)
│   ├── strategies/
│   │   ├── base.js           # BaseStrategy + Factory
│   │   ├── minimumDecrement.js
│   │   ├── targetBid.js
│   │   ├── competitive.js
│   │   ├── timeBased.js
│   │   └── index.js
│   ├── bidding/
│   │   ├── executor.js       # HTTP requests para portal
│   │   └── manager.js        # Orquestrador (EventEmitter)
│   └── web/server.js         # Express + WebSocket
├── public/index.html         # Painel web (HTML/JS puro)
├── certificados/             # .pfx aqui (gitignored)
├── config.yaml               # Config base
├── config.local.yaml         # Segredos (gitignored)
├── ecosystem.config.js       # PM2 config
├── deploy/
│   ├── setup-oracle-cloud.sh # Setup automatizado
│   └── backup.sh             # Backup diário (cron)
└── package.json
```

## 🔧 Estratégias Detalhadas

### 1. Minimum Decrement (Padrão)
Sempre dá o menor lance possível: `lance_atual - decremento`.
- `fixed_decrement_cents`: Valor fixo (padrão: 1 = R$ 0,01)
- `percentage_decrement`: % do lance atual (ex: 0.5 = 0,5%)
- `absolute_minimum`: Não desce abaixo disso

### 2. Target Bid
Tenta atingir valor alvo por item, descendo gradualmente.
- Configure `targets: { "itemId": centavos, "default": centavos }`
- `safety_margin_cents`: Margem acima do alvo
- `step_decrement_cents`: Passo por iteração

### 3. Competitive
Reage a concorrentes agressivos.
- Detecta concorrentes que dão lances de 1-2 centavos
- Responde com margem configurável
- Rate limit: `max_reactions_per_minute`

### 4. Time Based
Executa estratégia delegada em horários específicos (cron).
- `schedule`: Expressão cron
- `strategy`: Nome da estratégia a delegar

## 📊 Monitoramento e Logs

### Logs Principais (`logs/compras-bot-YYYY-MM-DD.log`)
```
2024-01-15 10:30:45.123 [INFO]: Lance enviado com sucesso { biddingId: "123", itemId: "1", value: "R$ 100,00", responseTimeMs: 245 }
```

### Auditoria (`logs/audit/audit-YYYY-MM-DD.log`) — JSON estruturado
```json
{
  "action": "BID_PLACED",
  "bidding_id": "123",
  "item_id": "1",
  "value_cents": 10000,
  "strategy": "minimum_decrement",
  "result": "success",
  "timestamp": "2024-01-15T10:30:45.123Z",
  "pid": 1234
}
```

### PM2
```bash
pm2 logs compras-bot          # Logs em tempo real
pm2 monit                     # Dashboard CPU/RAM
pm2 show compras-bot          # Detalhes do processo
```

## 🛡️ Segurança

- **Certificado A1**: mTLS nativo — chave privada nunca sai do servidor
- **Rate Limiting**: API web protegida (100 req/min por IP)
- **Validação**: Lance simulado antes de enviar
- **Auditoria**: Log imutável de todas as ações
- **Firewall**: Apenas portas 22 (SSH) e 3000 (Web) abertas

## 🐛 Troubleshooting

### Certificado não carrega
```bash
# Verificar arquivo
ls -la certificados/
file certificados/certificado.pfx

# Testar senha
openssl pkcs12 -in certificados/certificado.pfx -info -noout
```

### Erro de autenticação
```bash
# Testar via CLI
npm run dev -- test-auth

# Ver logs
pm2 logs compras-bot --lines 100
```

### Memória alta
```bash
# Ver uso
pm2 monit

# Reiniciar se > 350MB
pm2 restart compras-bot
```

### Porta 3000 inacessível
```bash
# Verificar firewall
sudo ufw status

# Verificar se processo roda
pm2 status
netstat -tlnp | grep 3000
```

## 📝 Licença

MIT — Use por sua conta e risco. **Não nos responsabilizamos por lances incorretos, prejuízos financeiros ou violações de termos do portal Compras.gov.br.**

## ⚠️ Disclaimer

> Este software é uma ferramenta de automação para participantes legítimos de licitações públicas brasileiras. O uso deve respeitar:
> - Lei 14.133/2021 (Nova Lei de Licitações)
> - Portarias e normas do Compras.gov.br
> - Termos de uso do portal
> - Ética profissional e comercial
>
> **Teste extensivamente em ambiente de homologação antes de usar em produção.**

---

**Desenvolvido para rodar leve, estável e auditável no Oracle Cloud Free Tier.** 🚀