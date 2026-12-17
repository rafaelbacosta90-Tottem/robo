import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import cors from 'cors';
import { getConfig } from '../config/index.js';
import { getLogger } from '../utils/logger.js';
import { getBiddingManager, createManager } from '../bidding/manager.js';
import { getAuth, resetAuth } from '../auth/index.js';
import { listStrategies } from '../strategies/index.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../..');

const logger = getLogger();

export function createWebServer() {
  const config = getConfig();
  const app = express();
  const server = createServer(app);

  // Middlewares
  app.use(cors(config.server?.cors || { origin: '*' }));
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Servir arquivos estáticos (painel web)
  const publicDir = path.join(PROJECT_ROOT, 'public');
  app.use(express.static(publicDir));

  // Rate limiting simples
  const rateLimitMap = new Map();
  const rateLimitWindow = config.security?.rate_limit?.window_ms || 60000;
  const rateLimitMax = config.security?.rate_limit?.max_requests || 100;

  app.use((req, res, next) => {
    const ip = req.ip || req.connection.remoteAddress;
    const now = Date.now();
    const windowStart = now - rateLimitWindow;

    if (!rateLimitMap.has(ip)) {
      rateLimitMap.set(ip, []);
    }

    const requests = rateLimitMap.get(ip).filter(t => t > windowStart);
    requests.push(now);
    rateLimitMap.set(ip, requests);

    if (requests.length > rateLimitMax) {
      return res.status(429).json({ error: 'Rate limit exceeded' });
    }

    next();
  });

  // ==================== API Routes ====================

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Status do robô
  app.get('/api/status', (req, res) => {
    const manager = getBiddingManager();
    res.json(manager.getStatus());
  });

  // Configuração atual (sem segredos)
  app.get('/api/config', (req, res) => {
    const config = getConfig();
    const safeConfig = JSON.parse(JSON.stringify(config));
    // Remover segredos
    if (safeConfig.certificate) safeConfig.certificate.password = '***';
    if (safeConfig.govbr) {
      safeConfig.govbr.password = '***';
      safeConfig.govbr.totp_secret = '***';
      safeConfig.govbr.session_token = '***';
      safeConfig.govbr.session_cookies = '***';
    }
    if (safeConfig.notifications) safeConfig.notifications.webhook_url = '***';
    if (safeConfig.security) safeConfig.security.session_secret = '***';
    res.json(safeConfig);
  });

  // Estratégias disponíveis
  app.get('/api/strategies', (req, res) => {
    res.json({ strategies: listStrategies() });
  });

  // Listar pregões ativos
  app.get('/api/biddings', (req, res) => {
    const manager = getBiddingManager();
    const status = manager.getStatus();
    res.json({ biddings: status.biddings });
  });

  // Adicionar pregão manualmente
  app.post('/api/biddings', async (req, res) => {
    try {
      const { biddingId, strategy, strategyConfig } = req.body;
      if (!biddingId) {
        return res.status(400).json({ error: 'biddingId é obrigatório' });
      }

      const manager = getBiddingManager();
      const session = await manager.addBidding(biddingId);

      // Aplicar estratégia customizada se fornecida
      if (strategy && session) {
        for (const [itemId, itemSession] of session.items) {
          const { createStrategy } = await import('../strategies/index.js');
          itemSession.strategy = await createStrategy(strategy, strategyConfig || {});
        }
      }

      res.json({ success: true, session: manager.getStatus().biddings.find(b => b.biddingId === biddingId) });
    } catch (e) {
      logger.error({ error: e.message }, 'Erro ao adicionar pregão');
      res.status(500).json({ error: e.message });
    }
  });

  // Remover pregão
  app.delete('/api/biddings/:biddingId', async (req, res) => {
    try {
      const { biddingId } = req.params;
      const { reason } = req.body;
      const manager = getBiddingManager();
      await manager.removeBidding(biddingId, reason || 'Removido via API');
      res.json({ success: true });
    } catch (e) {
      logger.error({ error: e.message }, 'Erro ao remover pregão');
      res.status(500).json({ error: e.message });
    }
  });

  // Forçar lance em item
  app.post('/api/biddings/:biddingId/items/:itemId/bid', async (req, res) => {
    try {
      const { biddingId, itemId } = req.params;
      const manager = getBiddingManager();
      const result = await manager.forceBid(biddingId, itemId);
      res.json(result);
    } catch (e) {
      logger.error({ error: e.message }, 'Erro ao forçar lance');
      res.status(500).json({ error: e.message });
    }
  });

  // Certificado - info
  app.get('/api/certificate', async (req, res) => {
    try {
      const { getCertificateAuth } = await import('../auth/certificate.js');
      const certAuth = await getCertificateAuth();
      res.json(certAuth.getInfo());
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Certificado - upload (multipart/form-data)
  app.post('/api/certificate/upload', async (req, res) => {
    // TODO: Implementar upload de .pfx via multipart
    res.status(501).json({ error: 'Upload não implementado - coloque .pfx em ./certificados/' });
  });

  // Testar autenticação
  app.post('/api/auth/test', async (req, res) => {
    try {
      resetAuth();
      await getAuth();
      res.json({ success: true, message: 'Autenticação OK' });
    } catch (e) {
      res.status(400).json({ success: false, error: e.message });
    }
  });

  // Logs recentes
  app.get('/api/logs', (req, res) => {
    const config = getConfig();
    const logDir = config.logging?.dir || path.join(PROJECT_ROOT, 'logs');
    const lines = parseInt(req.query.lines) || 100;

    try {
      const files = fs.readdirSync(logDir)
        .filter(f => f.endsWith('.log'))
        .sort()
        .reverse();

      if (files.length === 0) {
        return res.json({ logs: [] });
      }

      const latestFile = path.join(logDir, files[0]);
      const content = fs.readFileSync(latestFile, 'utf8');
      const allLines = content.trim().split('\n');
      res.json({ logs: allLines.slice(-lines) });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ==================== WebSocket para tempo real ====================
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    logger.debug({ ip: req.socket.remoteAddress }, 'WebSocket conectado');

    // Enviar status inicial
    const manager = getBiddingManager();
    ws.send(JSON.stringify({
      type: 'status',
      data: manager.getStatus(),
    }));

    // Heartbeat
    const heartbeat = setInterval(() => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      } else {
        clearInterval(heartbeat);
      }
    }, 30000);

    ws.on('close', () => {
      clearInterval(heartbeat);
      logger.debug('WebSocket desconectado');
    });

    ws.on('error', (e) => {
      logger.warn({ error: e.message }, 'WebSocket erro');
    });
  });

  // Broadcast para todos clientes WebSocket
  function broadcast(event, data) {
    const message = JSON.stringify({ type: event, data, timestamp: new Date().toISOString() });
    wss.clients.forEach(client => {
      if (client.readyState === 1) { // OPEN
        client.send(message);
      }
    });
  }

  // Eventos do manager -> WebSocket
  const manager = getBiddingManager();
  manager.on('bid_placed', (data) => broadcast('bid_placed', data));
  manager.on('bidding_enrolled', (data) => broadcast('bidding_enrolled', { biddingId: data.biddingId, object: data.bidding.object }));
  manager.on('bidding_stopped', (data) => broadcast('bidding_stopped', { biddingId: data.biddingId, reason: data.stopReason }));
  manager.on('error', (data) => broadcast('error', data));
  manager.on('started', () => broadcast('started', {}));
  manager.on('stopped', () => broadcast('stopped', {}));

  // Fallback: servir index.html para rotas não-API (SPA)
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
      return next();
    }
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return { app, server, wss, broadcast };
}

export async function startWebServer() {
  const config = getConfig();
  const { server } = createWebServer();

  return new Promise((resolve) => {
    server.listen(config.server?.port || 3000, config.server?.host || '0.0.0.0', () => {
      logger.info({ port: config.server?.port }, 'Servidor web iniciado');
      resolve(server);
    });
  });
}