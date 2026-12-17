/**
 * PM2 Ecosystem Config para Compras Bot
 * Rode: pm2 start ecosystem.config.js
 *
 * Para Oracle Cloud Free Tier (1GB RAM, AMD x86_64):
 * - max_memory_restart: 350M (deixa ~650MB para SO + buffer)
 * - instances: 1 (single thread - Node.js é single-threaded)
 * - node_args: --max-old-space-size=300 (limita heap V8)
 */

export default {
  apps: [{
    name: 'compras-bot',
    script: 'src/index.js',
    interpreter: 'node',
    interpreter_args: '--max-old-space-size=300',

    // Diretório de trabalho
    cwd: '/home/ubuntu/compras-bot',  // AJUSTE PARA SEU CAMINHO

    // Variáveis de ambiente
    env: {
      NODE_ENV: 'production',
      PORT: 3000,
      # CERT_PASSWORD será lido do arquivo config.local.yaml ou variável de ambiente
    },

    // Monitoramento de memória
    max_memory_restart: '350M',

    // Reinicialização
    autorestart: true,
    watch: false,  // Desligado em produção
    ignore_watch: ['logs', 'data', 'backups', 'certificados', 'node_modules', '.git'],

    // Logs PM2
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    out_file: '/home/ubuntu/compras-bot/logs/pm2-out.log',
    error_file: '/home/ubuntu/compras-bot/logs/pm2-error.log',
    merge_logs: true,
    log_type: 'json',

    // Tempo de espera antes de considerar app "online"
    wait_ready: true,
    listen_timeout: 10000,

    // Restart delay
    restart_delay: 5000,

    // Max restarts em 1 hora
    max_restarts: 10,
    min_uptime: '60s',
  }],

  // Configuração de deploy (opcional)
  deploy: {
    production: {
      user: 'ubuntu',
      host: 'seu-ip-oracle-cloud',
      ref: 'origin/main',
      repo: 'git@github.com:seu-usuario/compras-bot.git',
      path: '/home/ubuntu/compras-bot',
      'pre-deploy-local': '',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env production',
      'pre-setup': '',
    },
  },
};