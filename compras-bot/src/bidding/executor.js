import { request, getHttpClient } from '../auth/index.js';
import { getConfig } from '../config/index.js';
import { getLogger, auditBid } from '../utils/logger.js';
import { BaseStrategy } from '../strategies/base.js';

const logger = getLogger();

/**
 * Executor de lances - faz as requisições HTTP reais para o portal
 */
export class BidExecutor {
  constructor() {
    this.config = getConfig().bidding || {};
    this.portalConfig = getConfig().portal;
    this.lastBidTime = 0;
    this.pendingValidations = new Map(); // biddingId:itemId -> promise
  }

  /**
   * Obtém lance atual (menor) para um item
   */
  async getCurrentLowest(biddingId, itemId) {
    try {
      const endpoint = this.portalConfig.endpoints.current_lowest
        .replace('{id}', biddingId)
        .replace('{itemId}', itemId);

      const response = await request({
        url: endpoint,
        method: 'GET',
      });

      if (response.status === 200 && response.data?.value_cents !== undefined) {
        return response.data.value_cents;
      }
      return null;
    } catch (e) {
      logger.warn({ biddingId, itemId, error: e.message }, 'Erro ao obter lance atual');
      return null;
    }
  }

  /**
   * Obtém histórico de lances do item
   */
  async getBidHistory(biddingId, itemId) {
    try {
      const endpoint = this.portalConfig.endpoints.bid_history
        .replace('{id}', biddingId)
        .replace('{itemId}', itemId);

      const response = await request({
        url: endpoint,
        method: 'GET',
      });

      if (response.status === 200 && Array.isArray(response.data)) {
        return response.data.map(b => ({
          bidder_id: b.bidder_id,
          bidder_name: b.bidder_name,
          value_cents: b.value_cents,
          timestamp: b.timestamp,
        }));
      }
      return [];
    } catch (e) {
      logger.warn({ biddingId, itemId, error: e.message }, 'Erro ao obter histórico');
      return [];
    }
  }

  /**
   * Obtém detalhes do item (valor estimado, mínimo, etc)
   */
  async getItemDetails(biddingId, itemId) {
    try {
      const endpoint = this.portalConfig.endpoints.bidding_items
        .replace('{id}', biddingId)
        .replace('{itemId}', itemId);

      const response = await request({
        url: endpoint,
        method: 'GET',
      });

      if (response.status === 200 && response.data) {
        const item = response.data;
        return {
          estimatedValueCents: item.estimated_value_cents || item.valor_estimado_centavos,
          minBidCents: item.min_bid_cents || item.lance_minimo_centavos,
          maxBidCents: item.max_bid_cents || item.lance_maximo_centavos,
          description: item.description || item.descricao,
          quantity: item.quantity || item.quantidade || 1,
        };
      }
      return {};
    } catch (e) {
      logger.warn({ biddingId, itemId, error: e.message }, 'Erro ao obter detalhes do item');
      return {};
    }
  }

  /**
   * Valida lance antes de enviar (simulação)
   */
  async validateBid(biddingId, itemId, valueCents) {
    if (!this.config.validate_before_send) return { valid: true };

    try {
      // Alguns portais têm endpoint de validação/simulação
      const endpoint = `/api/biddings/${biddingId}/items/${itemId}/bids/validate`;
      const response = await request({
        url: endpoint,
        method: 'POST',
        data: { value_cents: valueCents },
      });

      return {
        valid: response.status === 200 && response.data?.valid !== false,
        errors: response.data?.errors || [],
      };
    } catch (e) {
      // Se endpoint não existe, assumir válido
      logger.debug({ biddingId, itemId }, 'Endpoint de validação não disponível');
      return { valid: true };
    }
  }

  /**
   * Envia lance para o portal
   */
  async placeBid(biddingId, itemId, valueCents, strategyName) {
    const startTime = Date.now();

    // Rate limiting: respeitar intervalo mínimo
    const minInterval = this.config.min_interval_ms || 3000;
    const elapsed = Date.now() - this.lastBidTime;
    if (elapsed < minInterval) {
      const wait = minInterval - elapsed;
      logger.debug({ wait }, 'Aguardando rate limit');
      await new Promise(r => setTimeout(r, wait));
    }

    // Validar antes de enviar
    const validation = await this.validateBid(biddingId, itemId, valueCents);
    if (!validation.valid) {
      const error = `Validação falhou: ${validation.errors.join(', ')}`;
      auditBid({
        biddingId,
        itemId,
        valueCents,
        strategy: strategyName,
        success: false,
        error,
        responseTimeMs: Date.now() - startTime,
      });
      throw new Error(error);
    }

    // Enviar lance
    const endpoint = this.portalConfig.endpoints.place_bid
      .replace('{id}', biddingId)
      .replace('{itemId}', itemId);

    let response;
    let retries = 0;
    const maxRetries = this.config.max_retries || 3;
    const baseDelay = this.config.retry_base_ms || 1000;

    while (retries <= maxRetries) {
      try {
        response = await request({
          url: endpoint,
          method: 'POST',
          data: { value_cents: valueCents },
        });

        if (response.status === 200 || response.status === 201) {
          break; // Sucesso
        }

        // Erro 429 = rate limited
        if (response.status === 429) {
          const retryAfter = response.headers['retry-after'] ? parseInt(response.headers['retry-after']) * 1000 : baseDelay * Math.pow(2, retries);
          logger.warn({ retryAfter, attempt: retries + 1 }, 'Rate limited, aguardando...');
          await new Promise(r => setTimeout(r, retryAfter));
          retries++;
          continue;
        }

        // Outros erros
        throw new Error(`HTTP ${response.status}: ${JSON.stringify(response.data)}`);
      } catch (e) {
        retries++;
        if (retries > maxRetries) {
          throw e;
        }
        const delay = baseDelay * Math.pow(2, retries - 1);
        logger.warn({ error: e.message, retry: retries, delay }, 'Erro ao enviar lance, retrying...');
        await new Promise(r => setTimeout(r, delay));
      }
    }

    this.lastBidTime = Date.now();
    const responseTimeMs = Date.now() - startTime;

    // Verificar se lance foi aceito
    const success = response.status === 200 || response.status === 201;
    const error = success ? null : `HTTP ${response.status}: ${JSON.stringify(response.data)}`;

    auditBid({
      biddingId,
      itemId,
      valueCents,
      strategy: strategyName,
      success,
      error,
      responseTimeMs,
      previousLowest: null, // Preenchido pelo manager
    });

    if (!success) {
      throw new Error(error);
    }

    logger.info({
      biddingId,
      itemId,
      value: BaseStrategy.formatCents(valueCents),
      responseTimeMs,
    }, 'Lance enviado com sucesso');

    return {
      success: true,
      bidId: response.data?.bid_id || response.data?.id,
      timestamp: response.data?.timestamp || new Date().toISOString(),
      valueCents,
    };
  }

  /**
   * Executa lance completo: obtém contexto, calcula via estratégia, envia
   */
  async executeBid(biddingId, itemId, strategy, contextOverrides = {}) {
    // Obter dados atuais
    const [currentLowest, bidHistory, itemDetails] = await Promise.all([
      this.getCurrentLowest(biddingId, itemId),
      this.getBidHistory(biddingId, itemId),
      this.getItemDetails(biddingId, itemId),
    ]);

    // Montar contexto para estratégia
    const context = {
      biddingId,
      itemId,
      itemDescription: itemDetails.description,
      itemQuantity: itemDetails.quantity,
      currentLowestCents: currentLowest,
      myLastBidCents: contextOverrides.myLastBidCents, // Preenchido pelo manager
      estimatedValueCents: itemDetails.estimatedValueCents,
      minBidCents: itemDetails.minBidCents || 1,
      maxBidCents: itemDetails.maxBidCents || itemDetails.estimatedValueCents,
      competitorBids: bidHistory,
      timeRemainingMs: contextOverrides.timeRemainingMs,
      roundNumber: contextOverrides.roundNumber,
      strategyConfig: contextOverrides.strategyConfig,
    };

    // Calcular lance via estratégia
    const bidResult = await strategy.calculateBid(context);

    if (!bidResult.shouldBid) {
      return {
        executed: false,
        reason: bidResult.reason,
        bidResult,
      };
    }

    // Validar lance calculado
    const validation = strategy.validateBid(bidResult.valueCents, context);
    if (!validation.valid) {
      return {
        executed: false,
        reason: `Lance calculado inválido: ${validation.errors.join('; ')}`,
        bidResult,
      };
    }

    // Enviar lance
    try {
      const result = await this.placeBid(biddingId, itemId, bidResult.valueCents, strategy.name);
      return {
        executed: true,
        result,
        bidResult,
      };
    } catch (e) {
      return {
        executed: false,
        reason: e.message,
        bidResult,
        error: e,
      };
    }
  }
}

let executorInstance = null;

export function getBidExecutor() {
  if (!executorInstance) {
    executorInstance = new BidExecutor();
  }
  return executorInstance;
}