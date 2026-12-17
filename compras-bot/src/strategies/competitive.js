import { BaseStrategy, StrategyFactory } from './base.js';
import { getConfig } from '../config/index.js';
import { getLogger } from '../utils/logger.js';

const logger = getLogger();

/**
 * Estratégia Competitiva
 * Reage a lances de concorrentes específicos
 * - Identifica concorrentes recorrentes
 * - Ajusta agressividade baseada no comportamento deles
 * - Evita "guerra de lances" desnecessária
 */
export class CompetitiveStrategy extends BaseStrategy {
  constructor(config = {}) {
    super('competitive', config);
    const stratConfig = getConfig().strategies?.competitive || {};

    this.reactToCompetitors = config.react_to_competitors ?? stratConfig.react_to_competitors ?? true;
    this.reactionMarginCents = config.reaction_margin_cents ?? stratConfig.reaction_margin_cents ?? 1;
    this.maxReactionsPerMinute = config.max_reactions_per_minute ?? stratConfig.max_reactions_per_minute ?? 10;

    // Controle de rate limiting
    this.reactionTimes = [];
    // Perfil de concorrentes detectados
    this.competitorProfiles = new Map();
  }

  /**
   * Analisa histórico de lances e identifica padrões
   */
  analyzeCompetitors(context) {
    const profiles = new Map();

    for (const bid of context.competitorBids) {
      const key = bid.bidder_id || bid.bidder_name || 'unknown';
      if (!profiles.has(key)) {
        profiles.set(key, {
          id: key,
          name: bid.bidder_name || key,
          bids: [],
          totalBids: 0,
          avgDecrementCents: 0,
          lastBidTime: null,
          isAggressive: false,
        });
      }
      const profile = profiles.get(key);
      profile.bids.push(bid);
      profile.totalBids++;
      profile.lastBidTime = bid.timestamp;
    }

    // Calcular médias
    for (const [, profile] of profiles) {
      if (profile.bids.length >= 2) {
        let totalDecrement = 0;
        for (let i = 1; i < profile.bids.length; i++) {
          totalDecrement += profile.bids[i-1].value_cents - profile.bids[i].value_cents;
        }
        profile.avgDecrementCents = totalDecrement / (profile.bids.length - 1);
        profile.isAggressive = profile.avgDecrementCents <= 2; // Decrementos de 1-2 centavos = agressivo
      }
      this.competitorProfiles.set(profile.id, profile);
    }

    return profiles;
  }

  /**
   * Verifica rate limiting de reações
   */
  canReact() {
    const now = Date.now();
    // Limpar reações antigas (> 1 minuto)
    this.reactionTimes = this.reactionTimes.filter(t => now - t < 60000);
    return this.reactionTimes.length < this.maxReactionsPerMinute;
  }

  /**
   * Registra uma reação
   */
  recordReaction() {
    this.reactionTimes.push(Date.now());
  }

  async calculateBid(context) {
    const currentLowest = context.currentLowestCents;
    const myLastBid = context.myLastBidCents;

    if (!currentLowest) {
      // Sem lance atual - usar estratégia conservadora inicial
      return new BidResult({
        shouldBid: true,
        valueCents: context.maxBidCents || context.estimatedValueCents,
        reason: 'Primeiro lance - valor de referência',
        confidence: 0.6,
      });
    }

    // Analisar concorrentes
    const profiles = this.analyzeCompetitors(context);
    const aggressiveCompetitors = Array.from(profiles.values()).filter(p => p.isAggressive);

    // Se sou o menor lance, não reagir (a menos que haja concorrente agressivo chegando)
    if (myLastBid && myLastBid === currentLowest) {
      // Verificar se há concorrente agressivo que pode me ultrapassar
      const recentAggressive = aggressiveCompetitors.filter(p =>
        p.lastBidTime && (Date.now() - new Date(p.lastBidTime).getTime()) < 30000
      );

      if (recentAggressive.length > 0 && this.canReact()) {
        // Descer um pouco para manter vantagem
        const nextBid = Math.max(currentLowest - this.reactionMarginCents, context.minBidCents);
        const validation = this.validateBid(nextBid, context);
        if (validation.valid) {
          this.recordReaction();
          return new BidResult({
            shouldBid: true,
            valueCents: nextBid,
            reason: `Defesa contra concorrente agressivo (${recentAggressive.length} detectados)`,
            confidence: 0.75,
            metadata: { defensive: true, aggressive_competitors: recentAggressive.length },
          });
        }
      }

      return new BidResult({
        shouldBid: false,
        valueCents: currentLowest,
        reason: 'Já sou o menor lance',
        confidence: 1,
        metadata: { already_winning: true },
      });
    }

    // Não sou o menor - decidir se reajo
    if (!this.reactToCompetitors) {
      return new BidResult({
        shouldBid: false,
        valueCents: 0,
        reason: 'Reação a concorrentes desabilitada',
        confidence: 0,
      });
    }

    if (!this.canReact()) {
      return new BidResult({
        shouldBid: false,
        valueCents: 0,
        reason: 'Rate limit de reações atingido',
        confidence: 0,
        metadata: { rate_limited: true },
      });
    }

    // Calcular lance: atual - margem de reação
    let proposedBid = currentLowest - this.reactionMarginCents;

    // Ajustar baseado no perfil do concorrente que está ganhando
    const winningBidder = context.competitorBids.find(b => b.value_cents === currentLowest);
    if (winningBidder) {
      const profile = profiles.get(winningBidder.bidder_id || winningBidder.bidder_name);
      if (profile && profile.isAggressive) {
        // Concorrente agressivo - descer um pouco mais para desencorajar
        proposedBid = Math.max(currentLowest - (this.reactionMarginCents * 2), context.minBidCents);
      }
    }

    // Não descer abaixo do mínimo
    proposedBid = Math.max(proposedBid, context.minBidCents);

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

    this.recordReaction();

    logger.debug({
      currentLowest: BaseStrategy.formatCents(currentLowest),
      proposedBid: BaseStrategy.formatCents(proposedBid),
      aggressiveCompetitors: aggressiveCompetitors.length,
      reactionCount: this.reactionTimes.length,
    }, 'Competitive calculado');

    return new BidResult({
      shouldBid: true,
      valueCents: proposedBid,
      reason: `Reação a lance de concorrente (margem: ${BaseStrategy.formatCents(this.reactionMarginCents)})`,
      confidence: 0.8,
      metadata: {
        reaction_margin_cents: this.reactionMarginCents,
        aggressive_competitors: aggressiveCompetitors.length,
        current_lowest_cents: currentLowest,
      },
    });
  }
}

import { BidResult } from './base.js';

StrategyFactory.register('competitive', CompetitiveStrategy);