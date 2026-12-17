import { getConfig } from '../config/index.js';
import { getLogger } from '../utils/logger.js';

const logger = getLogger();

/**
 * Contexto passado para estratégias durante cálculo de lance
 */
export class StrategyContext {
  constructor(data) {
    this.biddingId = data.biddingId;
    this.itemId = data.itemId;
    this.itemDescription = data.itemDescription;
    this.itemQuantity = data.itemQuantity || 1;
    this.currentLowestCents = data.currentLowestCents; // Menor lance atual (centavos)
    this.myLastBidCents = data.myLastBidCents; // Meu último lance (centavos)
    this.estimatedValueCents = data.estimatedValueCents; // Valor estimado do edital (centavos)
    this.minBidCents = data.minBidCents; // Lance mínimo permitido (centavos)
    this.maxBidCents = data.maxBidCents; // Lance máximo (valor estimado ou teto)
    this.competitorBids = data.competitorBids || []; // Histórico de lances concorrentes
    this.timeRemainingMs = data.timeRemainingMs; // Tempo restante (ms)
    this.roundNumber = data.roundNumber || 1; // Número da rodada
    this.strategyConfig = data.strategyConfig || {}; // Config específica da estratégia
  }
}

/**
 * Resultado do cálculo de lance
 */
export class BidResult {
  constructor(data) {
    this.shouldBid = data.shouldBid !== false;
    this.valueCents = data.valueCents; // Valor do lance em centavos
    this.reason = data.reason || ''; // Justificativa
    this.confidence = data.confidence || 1.0; // 0-1
    this.metadata = data.metadata || {}; // Dados extras para log
  }
}

/**
 * Classe base para todas as estratégias
 */
export class BaseStrategy {
  constructor(name, config = {}) {
    this.name = name;
    this.config = config;
    this.globalConfig = getConfig().strategies?.[name] || {};
  }

  /**
   * Calcula próximo lance - DEVE ser implementado pelas subclasses
   * @param {StrategyContext} context
   * @returns {Promise<BidResult>}
   */
  async calculateBid(context) {
    throw new Error(`calculateBid() deve ser implementado por ${this.name}`);
  }

  /**
   * Valida se lance é aceitável
   */
  validateBid(valueCents, context) {
    const errors = [];

    if (valueCents < context.minBidCents) {
      errors.push(`Lance ${(valueCents/100).toFixed(2)} abaixo do mínimo ${(context.minBidCents/100).toFixed(2)}`);
    }

    if (context.maxBidCents && valueCents > context.maxBidCents) {
      errors.push(`Lance ${(valueCents/100).toFixed(2)} acima do máximo ${(context.maxBidCents/100).toFixed(2)}`);
    }

    if (context.myLastBidCents && valueCents >= context.myLastBidCents) {
      errors.push(`Lance ${(valueCents/100).toFixed(2)} não é menor que meu último lance ${(context.myLastBidCents/100).toFixed(2)}`);
    }

    if (context.currentLowestCents && valueCents >= context.currentLowestCents) {
      errors.push(`Lance ${(valueCents/100).toFixed(2)} não é menor que lance atual ${(context.currentLowestCents/100).toFixed(2)}`);
    }

    // Regra do portal: decremento mínimo de R$ 0,01
    if (context.currentLowestCents && (context.currentLowestCents - valueCents) < 1) {
      errors.push('Decremento mínimo é R$ 0,01');
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Formata centavos para string monetária
   */
  static formatCents(cents) {
    return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  /**
   * Parseia string monetária para centavos
   */
  static parseCents(value) {
    if (typeof value === 'number') return Math.round(value * 100);
    const cleaned = String(value).replace(/[^\d.,-]/g, '').replace(',', '.');
    return Math.round(parseFloat(cleaned) * 100);
  }
}

/**
 * Factory de estratégias
 */
export class StrategyFactory {
  static strategies = new Map();

  static register(name, strategyClass) {
    this.strategies.set(name.toLowerCase(), strategyClass);
  }

  static create(name, config = {}) {
    const StrategyClass = this.strategies.get(name.toLowerCase());
    if (!StrategyClass) {
      throw new Error(`Estratégia não registrada: ${name}. Disponíveis: ${Array.from(this.strategies.keys()).join(', ')}`);
    }
    return new StrategyClass(config);
  }

  static getAvailable() {
    return Array.from(this.strategies.keys());
  }

  static createDefault(config = {}) {
    const defaultName = getConfig().strategies?.default || 'minimum_decrement';
    return this.create(defaultName, config);
  }
}