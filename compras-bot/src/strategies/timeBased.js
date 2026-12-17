import { BaseStrategy, StrategyFactory } from './base.js';
import { getConfig } from '../config/index.js';
import { getLogger } from '../utils/logger.js';
import cron from 'node-cron';

const logger = getLogger();

/**
 * Estratégia Baseada em Tempo (Time-Based)
 * Executa lances em horários específicos via cron
 * Útil para: lances no último minuto, horários de menor concorrência, etc.
 */
export class TimeBasedStrategy extends BaseStrategy {
  constructor(config = {}) {
    super('time_based', config);
    const stratConfig = getConfig().strategies?.time_based || {};

    this.schedule = config.schedule || stratConfig.schedule || '0 9 * * 1-5'; // Padrão: 9h seg-sex
    this.strategyName = config.strategy || stratConfig.strategy || 'minimum_decrement';
    this.strategyConfig = config.strategy_config || stratConfig.strategy_config || {};

    this.cronJob = null;
    this.pendingExecutions = new Map(); // biddingId -> { itemId, resolve, reject }
    this.delegateStrategy = null;
  }

  /**
   * Inicializa estratégia delegada
   */
  async initDelegate() {
    const { StrategyFactory } = await import('./base.js');
    this.delegateStrategy = StrategyFactory.create(this.strategyName, this.strategyConfig);
  }

  /**
   * Agenda execução para um pregão/item
   */
  scheduleExecution(biddingId, itemId, executeFn) {
    const key = `${biddingId}:${itemId}`;

    // Cancelar agendamento anterior se existir
    if (this.pendingExecutions.has(key)) {
      clearTimeout(this.pendingExecutions.get(key).timeout);
    }

    // Calcular próximo horário de execução baseado no cron
    // Nota: node-cron não expõe "próxima execução" facilmente
    // Usamos setTimeout com verificação periódica
    const checkInterval = setInterval(() => {
      const now = new Date();
      // Verificar se cron matches agora (simplificado)
      // Em produção, usar biblioteca como cron-parser
      if (this.shouldExecuteNow(now)) {
        clearInterval(checkInterval);
        this.pendingExecutions.delete(key);
        executeFn().catch(e => logger.error({ error: e.message }, 'Erro em execução agendada'));
      }
    }, 30000); // Verificar a cada 30s

    this.pendingExecutions.set(key, {
      biddingId,
      itemId,
      timeout: checkInterval,
    });

    logger.info({ biddingId, itemId, schedule: this.schedule }, 'Execução agendada');
  }

  /**
   * Verifica se deve executar agora (simplificado)
   * Em produção, usar cron-parser para precisão
   */
  shouldExecuteNow(date) {
    // Implementação simplificada - verificar minuto/hora
    // Para produção, use: import cronParser from 'cron-parser'; cronParser.parseExpression(this.schedule).next()
    const minute = date.getMinutes();
    const hour = date.getHours();
    const dayOfWeek = date.getDay(); // 0=Dom, 1=Seg...

    // Parse básico do cron "min hour day month dow"
    const parts = this.schedule.split(' ');
    if (parts.length !== 5) return false;

    const [cronMin, cronHour, , , cronDow] = parts;

    const matchMin = cronMin === '*' || cronMin.split(',').includes(String(minute));
    const matchHour = cronHour === '*' || cronHour.split(',').includes(String(hour));
    const matchDow = cronDow === '*' || cronDow.split(',').includes(String(dayOfWeek));

    return matchMin && matchHour && matchDow;
  }

  /**
   * Cancela agendamento
   */
  cancelExecution(biddingId, itemId) {
    const key = `${biddingId}:${itemId}`;
    const entry = this.pendingExecutions.get(key);
    if (entry) {
      clearTimeout(entry.timeout);
      this.pendingExecutions.delete(key);
      logger.info({ biddingId, itemId }, 'Agendamento cancelado');
    }
  }

  /**
   * Calcula lance delegando para estratégia configurada
   */
  async calculateBid(context) {
    if (!this.delegateStrategy) {
      await this.initDelegate();
    }

    // Se não estiver no horário agendado, não dar lance
    if (!this.shouldExecuteNow(new Date())) {
      return new BidResult({
        shouldBid: false,
        valueCents: 0,
        reason: 'Fora do horário agendado',
        confidence: 0,
        metadata: { outside_schedule: true },
      });
    }

    return this.delegateStrategy.calculateBid(context);
  }

  /**
   * Para todos agendamentos
   */
  stop() {
    for (const [, entry] of this.pendingExecutions) {
      clearTimeout(entry.timeout);
    }
    this.pendingExecutions.clear();
    if (this.cronJob) {
      this.cronJob.stop();
      this.cronJob = null;
    }
  }
}

import { BidResult } from './base.js';

StrategyFactory.register('time_based', TimeBasedStrategy);