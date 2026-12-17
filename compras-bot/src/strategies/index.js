// Registrar todas as estratégias built-in
import './minimumDecrement.js';
import './targetBid.js';
import './competitive.js';
import './timeBased.js';

export { BaseStrategy, StrategyFactory, StrategyContext, BidResult } from './base.js';
export { MinimumDecrementStrategy } from './minimumDecrement.js';
export { TargetBidStrategy } from './targetBid.js';
export { CompetitiveStrategy } from './competitive.js';
export { TimeBasedStrategy } from './timeBased.js';

/**
 * Cria estratégia a partir do nome (usa config.global para parâmetros)
 */
export async function createStrategy(name, customConfig = {}) {
  const { StrategyFactory } = await import('./base.js');
  return StrategyFactory.create(name, customConfig);
}

/**
 * Lista estratégias disponíveis
 */
export function listStrategies() {
  const { StrategyFactory } = require('./base.js');
  return StrategyFactory.getAvailable();
}