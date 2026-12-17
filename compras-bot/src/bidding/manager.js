import { EventEmitter } from 'events';
import cron from 'node-cron';
import { getConfig } from '../config/index.js';
import { getLogger, auditLog } from '../utils/logger.js';
import { getBidExecutor } from './executor.js';
import { StrategyFactory, createStrategy } from '../strategies/index.js';
import { getAuth, resetAuth, request } from '../auth/index.js';

const logger = getLogger();

/**
 * Gerenciador principal do robô - orquestra tudo
 */
export class BiddingManager extends EventEmitter {
  constructor() {
    super();
    this.config = getConfig();
    this.executor = getBidExecutor();
    this.activeBiddings = new Map(); // biddingId -> BiddingSession
    this.discoveryInterval = null;
    this.running = false;
    this.strategies = new Map(); // biddingId:itemId -> strategy instance
  }

  /**
   * Inicia o robô
   */
  async start() {
    if (this.running) {
      logger.warn('Robô já está rodando');
      return;
    }

    logger.info('Iniciando robô de lances...');

    // Testar autenticação
    try {
      await getAuth();
      logger.info('Autenticação OK');
    } catch (e) {
      logger.error({ error: e.message }, 'Falha na autenticação');
      throw e;
    }

    this.running = true;

    // Iniciar monitoramento de pregões
    this.startDiscovery();

    // Carregar pregões salvos do banco (TODO: implementar)
    await this.loadActiveBiddings();

    this.emit('started');
    logger.info('Robô iniciado com sucesso');
  }

  /**
   * Para o robô
   */
  async stop() {
    if (!this.running) return;

    logger.info('Parando robô...');
    this.running = false;

    // Parar discovery
    if (this.discoveryInterval) {
      clearInterval(this.discoveryInterval);
      this.discoveryInterval = null;
    }

    // Parar todas sessões ativas
    for (const [, session] of this.activeBiddings) {
      await this.stopBiddingSession(session.biddingId, 'Sistema parado');
    }

    this.emit('stopped');
    logger.info('Robô parado');
  }

  /**
   * Inicia monitoramento de novos pregões
   */
  startDiscovery() {
    const intervalMs = this.config.monitoring?.check_interval_ms || 60000;

    this.discoveryInterval = setInterval(async () => {
      if (!this.running) return;
      try {
        await this.discoverBiddings();
      } catch (e) {
        logger.error({ error: e.message }, 'Erro no discovery');
      }
    }, intervalMs);

    // Executar imediatamente
    this.discoverBiddings().catch(e => logger.error({ error: e.message }, 'Erro no discovery inicial'));

    logger.info({ intervalMs }, 'Monitoramento de pregões iniciado');
  }

  /**
   * Descobre pregões no portal
   */
  async discoverBiddings() {
    const filters = this.config.monitoring?.filters || {};
    const endpoint = this.config.portal.endpoints.biddings_list;

    try {
      const params = new URLSearchParams();
      if (filters.uasgs?.length) params.append('uasgs', filters.uasgs.join(','));
      if (filters.modalities?.length) params.append('modalities', filters.modalities.join(','));
      if (filters.status?.length) params.append('status', filters.status.join(','));
      if (filters.keywords?.length) params.append('keyword', filters.keywords.join(' '));
      if (filters.min_estimated_value_cents) params.append('min_value', filters.min_estimated_value_cents);
      if (filters.max_estimated_value_cents) params.append('max_value', filters.max_estimated_value_cents);

      const url = `${endpoint}?${params.toString()}`;
      const response = await request({
        url,
        method: 'GET',
      });

      if (response.status !== 200 || !Array.isArray(response.data)) {
        return;
      }

      for (const bidding of response.data) {
        if (this.shouldMonitor(bidding, filters)) {
          await this.enrollBidding(bidding);
        }
      }
    } catch (e) {
      logger.warn({ error: e.message }, 'Erro ao buscar pregões');
    }
  }

  /**
   * Verifica se pregão passa nos filtros
   */
  shouldMonitor(bidding, filters) {
    // Já monitorando?
    if (this.activeBiddings.has(bidding.id)) return false;

    // Filtro UASG
    if (filters.uasgs?.length && !filters.uasgs.includes(bidding.uasg)) return false;

    // Filtro modalidade
    if (filters.modalities?.length && !filters.modalities.includes(bidding.modality)) return false;

    // Filtro valor
    if (filters.min_estimated_value_cents && bidding.estimated_value_cents < filters.min_estimated_value_cents) return false;
    if (filters.max_estimated_value_cents && bidding.estimated_value_cents > filters.max_estimated_value_cents) return false;

    // Filtro palavra-chave
    if (filters.keywords?.length) {
      const text = `${bidding.object} ${bidding.description || ''}`.toLowerCase();
      if (!filters.keywords.some(k => text.includes(k.toLowerCase()))) return false;
    }

    // Filtro status
    if (filters.status?.length && !filters.status.includes(bidding.status)) return false;

    return true;
  }

  /**
   * Inscreve em um pregão (inicia monitoramento)
   */
  async enrollBidding(bidding) {
    logger.info({ biddingId: bidding.id, object: bidding.object }, 'Novo pregão detectado');

    // Buscar itens do pregão
    const items = await this.getBiddingItems(bidding.id);
    if (!items.length) {
      logger.warn({ biddingId: bidding.id }, 'Pregão sem itens');
      return;
    }

    // Criar sessão
    const session = {
      biddingId: bidding.id,
      bidding,
      items: new Map(),
      strategy: null,
      startedAt: new Date(),
      status: 'monitoring',
    };

    // Criar estratégia para cada item
    for (const item of items) {
      const strategyName = item.strategy || this.config.strategies?.default || 'minimum_decrement';
      const strategyConfig = item.strategy_config || {};
      const strategy = await createStrategy(strategyName, strategyConfig);

      session.items.set(item.id, {
        item,
        strategy,
        myLastBidCents: null,
        lastCheckAt: null,
        bidCount: 0,
      });
    }

    this.activeBiddings.set(bidding.id, session);
    this.emit('bidding_enrolled', session);

    // Iniciar monitoramento do pregão
    this.startBiddingMonitoring(session);

    // Auto-inscrever no portal se configurado
    if (this.config.monitoring?.auto_enroll) {
      await this.enrollInPortal(bidding.id);
    }
  }

  /**
   * Busca itens de um pregão
   */
  async getBiddingItems(biddingId) {
    const endpoint = this.config.portal.endpoints.bidding_items.replace('{id}', biddingId);
    try {
      const response = await request({ url: endpoint, method: 'GET' });
      if (response.status === 200 && Array.isArray(response.data)) {
        return response.data;
      }
    } catch (e) {
      logger.warn({ biddingId, error: e.message }, 'Erro ao buscar itens');
    }
    return [];
  }

  /**
   * Inicia monitoramento contínuo de um pregão
   */
  startBiddingMonitoring(session) {
    const checkInterval = setInterval(async () => {
      if (!this.running || this.activeBiddings.get(session.biddingId)?.status !== 'monitoring') {
        clearInterval(checkInterval);
        return;
      }
      await this.checkBidding(session);
    }, this.config.bidding?.min_interval_ms || 5000);

    session.checkInterval = checkInterval;
  }

  /**
   * Verifica pregão e executa lances se necessário
   */
  async checkBidding(session) {
    const { biddingId, items } = session;

    for (const [itemId, itemSession] of items) {
      if (itemSession.item.status === 'closed' || itemSession.item.status === 'cancelled') {
        continue;
      }

      try {
        // Executar lance via estratégia
        const result = await this.executor.executeBid(biddingId, itemId, itemSession.strategy, {
          myLastBidCents: itemSession.myLastBidCents,
          timeRemainingMs: itemSession.item.time_remaining_ms,
          roundNumber: itemSession.item.round_number,
        });

        if (result.executed && result.result.success) {
          // Atualizar último lance
          itemSession.myLastBidCents = result.result.valueCents;
          itemSession.bidCount++;
          itemSession.lastBidAt = new Date();

          this.emit('bid_placed', {
            biddingId,
            itemId,
            valueCents: result.result.valueCents,
            strategy: itemSession.strategy.name,
          });

          logger.info({
            biddingId,
            itemId,
            value: (result.result.valueCents / 100).toFixed(2),
            bidCount: itemSession.bidCount,
          }, 'Lance executado');

          // Verificar se ganhou
          if (this.config.bidding?.stop_at_minimum) {
            const currentLowest = await this.executor.getCurrentLowest(biddingId, itemId);
            if (currentLowest === result.result.valueCents) {
              // Sou o menor - continuar monitorando
            }
          }
        } else if (!result.executed) {
          logger.debug({ biddingId, itemId, reason: result.reason }, 'Lance não executado');
        }
      } catch (e) {
        logger.error({ biddingId, itemId, error: e.message }, 'Erro ao verificar item');
        this.emit('error', { biddingId, itemId, error: e.message });
      }

      itemSession.lastCheckAt = new Date();
    }
  }

  /**
   * Para monitoramento de um pregão
   */
  async stopBiddingSession(biddingId, reason) {
    const session = this.activeBiddings.get(biddingId);
    if (!session) return;

    if (session.checkInterval) {
      clearInterval(session.checkInterval);
    }

    session.status = 'stopped';
    session.stoppedAt = new Date();
    session.stopReason = reason;

    this.emit('bidding_stopped', session);
    this.activeBiddings.delete(biddingId);

    logger.info({ biddingId, reason }, 'Sessão de pregão parada');
  }

  /**
   * Inscreve no portal (se necessário)
   */
  async enrollInPortal(biddingId) {
    // Alguns pregões exigem inscrição prévia
    // Implementar se necessário
  }

  /**
   * Carrega pregões ativos do banco (placeholder)
   */
  async loadActiveBiddings() {
    // TODO: Implementar carregamento do SQLite
  }

  /**
   * Adiciona pregão manualmente via API/web
   */
  async addBidding(biddingId, options = {}) {
    if (this.activeBiddings.has(biddingId)) {
      throw new Error(`Pregão ${biddingId} já está sendo monitorado`);
    }

    // Buscar detalhes do pregão
    const endpoint = this.config.portal.endpoints.bidding_detail.replace('{id}', biddingId);
    const response = await request({ url: endpoint, method: 'GET' });

    if (response.status !== 200) {
      throw new Error(`Pregão ${biddingId} não encontrado`);
    }

    const bidding = response.data;
    await this.enrollBidding(bidding);
    return this.activeBiddings.get(biddingId);
  }

  /**
   * Remove pregão
   */
  async removeBidding(biddingId, reason = 'Removido manualmente') {
    await this.stopBiddingSession(biddingId, reason);
  }

  /**
   * Obtém status de todos pregões
   */
  getStatus() {
    const status = {
      running: this.running,
      activeBiddings: this.activeBiddings.size,
      biddings: [],
    };

    for (const [biddingId, session] of this.activeBiddings) {
      const items = [];
      for (const [itemId, itemSession] of session.items) {
        items.push({
          itemId,
          description: itemSession.item.description,
          strategy: itemSession.strategy.name,
          myLastBidCents: itemSession.myLastBidCents,
          bidCount: itemSession.bidCount,
          lastCheckAt: itemSession.lastCheckAt,
          status: itemSession.item.status,
        });
      }
      status.biddings.push({
        biddingId,
        object: session.bidding.object,
        uasg: session.bidding.uasg,
        modality: session.bidding.modality,
        status: session.status,
        startedAt: session.startedAt,
        items,
      });
    }

    return status;
  }

  /**
   * Força execução de estratégia em item específico
   */
  async forceBid(biddingId, itemId) {
    const session = this.activeBiddings.get(biddingId);
    if (!session) throw new Error('Pregão não encontrado');

    const itemSession = session.items.get(itemId);
    if (!itemSession) throw new Error('Item não encontrado');

    const result = await this.executor.executeBid(biddingId, itemId, itemSession.strategy, {
      myLastBidCents: itemSession.myLastBidCents,
      timeRemainingMs: itemSession.item.time_remaining_ms,
    });

    if (result.executed && result.result.success) {
      itemSession.myLastBidCents = result.result.valueCents;
      itemSession.bidCount++;
    }

    return result;
  }
}

let managerInstance = null;

export function getBiddingManager() {
  if (!managerInstance) {
    managerInstance = new BiddingManager();
  }
  return managerInstance;
}

export async function createManager() {
  const manager = new BiddingManager();
  await manager.start();
  return manager;
}