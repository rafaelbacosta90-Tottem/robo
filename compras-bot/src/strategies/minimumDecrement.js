import { BaseStrategy, StrategyFactory } from './base.js';
import { getConfig } from '../config/index.js';
import { getLogger } from '../utils/logger.js';

const logger = getLogger();

/**
 * Estratégia de Decremento Mínimo
 * Sempre dá o menor lance possível (lance atual - decremento mínimo)
 * Configurável: decremento fixo (centavos) ou percentual
 */
export class MinimumDecrementStrategy extends BaseStrategy {
  constructor(config = {}) {
    super('minimum_decrement', config);
    const stratConfig = getConfig().strategies?.minimum_decrement || {};
    this.fixedDecrementCents = config.fixed_decrement_cents ?? stratConfig.fixed_decrement_cents ?? 1;
    this.percentageDecrement = config.percentage_decrement ?? stratConfig.percentage_decrement ?? null;
    this.absoluteMinimum = config.absolute_minimum ?? stratConfig.absolute_minimum ?? null;
  }

  async calculateBid(context) {
    const currentLowest = context.currentLowestCents;

    if (!currentLowest) {
      // Sem lance atual - ofertar valor estimado ou teto
      const bidValue = context.maxBidCents || context.estimatedValueCents;
      if (!bidValue) {
        return new BidResult({
          shouldBid: false,
          valueCents: 0,
          reason: 'Sem lance atual e sem valor de referência',
        });
      }
      return new BidResult({
        shouldBid: true,
        valueCents: bidValue,
        reason: 'Primeiro lance - ofertando valor de referência',
        confidence: 0.7,
      });
    }

    // Calcular decremento
    let decrementCents = this.fixedDecrementCents;

    if (this.percentageDecrement) {
      const pctDecrement = Math.max(1, Math.round(currentLowest * this.percentageDecrement / 100));
      decrementCents = Math.max(decrementCents, pctDecrement);
    }

    // Lance proposto = lance atual - decremento
    let proposedBid = currentLowest - decrementCents;

    // Não descer abaixo do mínimo absoluto
    if (this.absoluteMinimum && proposedBid < this.absoluteMinimum) {
      proposedBid = this.absoluteMinimum;
    }

    // Não descer abaixo do lance mínimo do edital
    if (proposedBid < context.minBidCents) {
      proposedBid = context.minBidCents;
    }

    // Validar
    const validation = this.validateBid(proposedBid, context);
    if (!validation.valid) {
      return new BidResult({
        shouldBid: false,
        valueCents: proposedBid,
        reason: `Lance inválido: ${validation.errors.join('; ')}`,
        confidence: 0,
      });
    }

    // Se já sou o menor lance, não preciso relançar (a menos que config force)
    if (context.myLastBidCents && context.myLastBidCents === currentLowest) {
      return new BidResult({
        shouldBid: false,
        valueCents: currentLowest,
        reason: 'Já sou o menor lance atual',
        confidence: 1,
        metadata: { already_winning: true },
      });
    }

    logger.debug({
      currentLowest: BaseStrategy.formatCents(currentLowest),
      proposedBid: BaseStrategy.formatCents(proposedBid),
      decrementCents: BaseStrategy.formatCents(decrementCents),
    }, 'MinimumDecrement calculado');

    return new BidResult({
      shouldBid: true,
      valueCents: proposedBid,
      reason: `Decremento de ${BaseStrategy.formatCents(decrementCents)} sobre lance atual`,
      confidence: 0.9,
      metadata: {
        decrement_cents: decrementCents,
        current_lowest_cents: currentLowest,
      },
    });
  }
}

import { BidResult } from './base.js';

StrategyFactory.register('minimum_decrement', MinimumDecrementStrategy);