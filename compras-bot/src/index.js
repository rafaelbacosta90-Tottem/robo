import { loadConfig, getConfig } from './config/index.js';
import { initLoggers, getLogger } from './utils/logger.js';
import { createWebServer } from './web/server.js';
import { createManager } from './bidding/manager.js';
import { fileURLToPath } from 'url';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carregar configuração imediatamente
loadConfig();
initLoggers();

const logger = getLogger();

/**
 * Função principal - inicia tudo
 */
async function main() {
  logger.info('=== Compras Bot v2.0 - Iniciando ===');

  const config = getConfig();

  try {
    // 1. Iniciar servidor web (API + painel)
    const { server } = await createWebServer();
    logger.info({ port: config.server.port }, 'Servidor web rodando');

    // 2. Iniciar gerenciador de lances (robô)
    const manager = await createManager();
    logger.info('Gerenciador de lances iniciado');

    // 3. Handlers de shutdown graceful
    const shutdown = async (signal) => {
      logger.info({ signal }, 'Sinal de encerramento recebido');
      await manager.stop();
      server.close(() => {
        logger.info('Servidor web fechado');
        process.exit(0);
      });

      // Force exit após 10s
      setTimeout(() => {
        logger.error('Forçando saída');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    // Log de configuração carregada (sem segredos)
    logger.info({
      authMethod: config.certificate?.path ? 'certificate' : (config.govbr?.enabled ? 'govbr' : 'none'),
      port: config.server.port,
      strategies: Object.keys(config.strategies || {}).filter(k => config.strategies[k]?.enabled),
      monitoring: config.monitoring?.filters,
    }, 'Configuração carregada');

  } catch (e) {
    logger.error({ error: e.message, stack: e.stack }, 'Erro fatal na inicialização');
    process.exit(1);
  }
}

// CLI simples para comandos diretos
const args = process.argv.slice(2);
const command = args[0];

if (command === 'test-auth') {
  // Testar apenas autenticação
  import('./auth/index.js').then(async ({ getAuth, resetAuth }) => {
    try {
      resetAuth();
      await getAuth();
      console.log('✅ Autenticação OK');
      process.exit(0);
    } catch (e) {
      console.error('❌ Falha na autenticação:', e.message);
      process.exit(1);
    }
  });
} else if (command === 'discover') {
  // Testar discovery de pregões
  import('./bidding/manager.js').then(async ({ createManager }) => {
    try {
      const manager = await createManager();
      await new Promise(r => setTimeout(r, 5000)); // Aguardar discovery
      const status = manager.getStatus();
      console.log('Pregões encontrados:', status.activeBiddings);
      console.log(JSON.stringify(status.biddings, null, 2));
      await manager.stop();
      process.exit(0);
    } catch (e) {
      console.error('Erro:', e.message);
      process.exit(1);
    }
  });
} else if (command === 'config') {
  // Mostrar configuração
  const config = getConfig();
  const safe = JSON.parse(JSON.stringify(config));
  if (safe.certificate) safe.certificate.password = '***';
  if (safe.govbr) {
    safe.govbr.password = '***';
    safe.govbr.totp_secret = '***';
  }
  console.log(JSON.stringify(safe, null, 2));
} else {
  // Modo padrão: iniciar tudo
  main();
}