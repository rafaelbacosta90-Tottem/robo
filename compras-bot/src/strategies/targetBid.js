import { BaseStrategy, StrategyFactory } from './base.js';
import { getConfig } from '../config/index.js';
import { getLogger } from '../utils/logger.js';

const logger = getLogger();

/**
 * Estratégia de Lance Alvo (Target Bid)
 * Tenta atingir um valor específico por item, descendo gradualmente
 * Útil quando você sabe seu custo máximo e quer se aproximar dele
 */
export class TargetBidStrategy extends BaseStrategy {
  constructor(config = {}) {
    super('target_bid', config);
    const stratConfig = getConfig().strategies?.target_bid || {};
    // Targets: { itemId: valor_em_centavos, default: valor_em_centavos }
    this.targets = config.targets || stratConfig.targets || {};
    // Margem de segurança acima do alvo (centavos)
    this.safetyMarginCents = config.safety_margin_cents ?? stratConfig.safety_margin_cents ?? 0;
    // Decremento por passo (centavos)
    this.stepDecrementCents = config.step_decrement_cents ?? stratConfig.step_decrement_cents ?? 1;
  }

  /**
   * Define alvo para um item
   */
  setTarget(itemId, valueCents) {
    this.targets[itemId] = valueCents;
  }

  /**
   * Obtém alvo para um item
   */
  getTarget(itemId) {
    return this.targets[itemId] || this.targets.default || null;
  }

  async calculateBid(context) {
    const targetCents = this.getTarget(context.itemId);

    if (!targetCents) {
      return new BidResult({
        shouldBid: false,
        valueCents: 0,
        reason: `Nenhum valor alvo configurado para item ${context.itemId}`,
        confidence: 0,
      });
    }

    const currentLowest = context.currentLowestCents;
    const myLastBid = context.myLastBidCents;

    // Se não há lance atual, começar no valor estimado ou teto
    if (!currentLowest) {
      const startValue = context.maxBidCents || context.estimatedValueCents;
      if (!startValue) {
        return new BidResult({
          shouldBid: false,
          valueCents: 0,
          reason: 'Sem lance atual e sem valor de referência',
        });
      }
      // Se alvo >= valor inicial, ofertar alvo + margem
      if (targetCents >= startValue) {
        return new BidResult({
          shouldBid: true,
          valueCents: targetCents + this.safetyMarginCents,
          reason: `Primeiro lance no alvo + margem`,
          confidence: 0.8,
        });
      }
      // Senão ofertar valor inicial
      return new BidResult({
        shouldBid: true,
        valueCents: startValue,
        reason: 'Primeiro lance no valor de referência',
        confidence: 0.7,
      });
    }

    // Se já atingi o alvo (meu lance <= alvo + margem), parar
    const effectiveTarget = targetCents + this.safetyMarginCents;
    if (myLastBid && myLastBid <= effectiveTarget) {
      return new BidResult({
        shouldBid: false,
        valueCents: myLastBid,
        reason: `Alvo atingido (${BaseStrategy.formatCents(myLastBid)} <= ${BaseStrategy.formatCents(effectiveTarget)})`,
        confidence: 1,
        metadata: { target_reached: true },
      });
    }

    // Se sou o menor lance atual mas ainda acima do alvo, descer um passo
    if (myLastBid && myLastBid === currentLowest) {
      const nextBid = Math.max(effectiveTarget, currentLowest - this.stepDecrementCents);
      const validation = this.validateBid(nextBid, context);
      if (validation.valid) {
        return new BidResult({
          shouldBid: true,
          valueCents: nextBid,
          reason: `Aproximando do alvo (passo de ${BaseStrategy.formatCents(this.stepDecrementCents)})`,
          confidence: 0.85,
        });
      }
    }

    // Lance proposto: menor entre (atual - passo) e alvo efetivo
    let proposedBid = Math.min(currentLowest - this.stepDecrementCents, effectiveTarget);

    // Não descer abaixo do mínimo do edital
    proposedBid = Math.max(proposedBid, context.minBidCents);

    // Validar
    const validation = this.validateBid(proposedBid, context);
    if (!validation.valid) {
      // Tentar alvo efetivo direto
      proposedBid = Math.max(effectiveTarget, context.minBidCents);
      const validation2 = this.validateBid(proposedBid, context);
      if (!validation2.valid) {
        return new BidResult({
          shouldBid: false,
          valueCents: proposedBid,
          reason: `Lance inválido: ${validation2.errors.join('; ')}`,
          confidence: 0,
        });
      }
    }

    logger.debug({
      target: BaseStrategy.formatCents(targetCents),
      currentLowest: BaseStrategy.formatCents(currentLowest),
      proposedBid: BaseStrategy.formatCents(proposedBid),
    }, 'TargetBid calculado');

    return new BidResult({
      shouldBid: true,
      valueCents: proposedBid,
      reason: `Direcionando para alvo ${BaseStrategy.formatCents(targetCents)}`,
      confidence: 0.85,
      metadata: {
        target_cents: targetCents,
        current_lowest_cents: currentLowest,
      },
    });
  }
}

import { BidResult } from './base.js';

StrategyFactory.register('target_bid', TargetBidStrategy);