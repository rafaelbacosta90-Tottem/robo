import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getConfig } from '../config/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let loggerInstance = null;
let auditLoggerInstance = null;

/**
 * Inicializa loggers com configuração do arquivo
 */
export function initLoggers() {
  const config = getConfig();
  const logDir = config.logging?.dir || path.resolve(__dirname, '../../logs');
  const auditDir = config.logging?.audit?.dir || path.resolve(logDir, 'audit');

  // Criar diretórios
  for (const dir of [logDir, auditDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const logFormat = winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
    winston.format.errors({ stack: true }),
    winston.format.printf(({ level, message, timestamp, ...meta }) => {
      let metaStr = '';
      if (Object.keys(meta).length > 0) {
        metaStr = ` ${JSON.stringify(meta)}`;
      }
      return `${timestamp} [${level.toUpperCase()}]: ${message}${metaStr}`;
    })
  );

  const consoleFormat = winston.format.combine(
    winston.format.colorize(),
    winston.format.timestamp({ format: 'HH:mm:ss' }),
    winston.format.printf(({ level, message, timestamp, ...meta }) => {
      let metaStr = '';
      if (Object.keys(meta).length > 0) {
        metaStr = ` ${JSON.stringify(meta, null, 2)}`;
      }
      return `${timestamp} ${level}: ${message}${metaStr}`;
    })
  );

  // Logger principal
  loggerInstance = winston.createLogger({
    level: config.logging?.level || 'info',
    format: logFormat,
    transports: [
      new winston.transports.Console({
        format: consoleFormat,
      }),
      new DailyRotateFile({
        dirname: logDir,
        filename: 'compras-bot-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        maxSize: config.logging?.max_size || '10m',
        maxFiles: `${config.logging?.max_days || 30}d`,
        zippedArchive: true,
      }),
      new DailyRotateFile({
        dirname: logDir,
        filename: 'compras-bot-error-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        level: 'error',
        maxSize: config.logging?.max_size || '10m',
        maxFiles: `${config.logging?.max_days || 30}d`,
        zippedArchive: true,
      }),
    ],
  });

  // Logger de auditoria (estruturado, JSON)
  if (config.logging?.audit?.enabled !== false) {
    auditLoggerInstance = winston.createLogger({
      level: 'info',
      format: winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZ' }),
        winston.format.json()
      ),
      transports: [
        new DailyRotateFile({
          dirname: auditDir,
          filename: 'audit-%DATE%.log',
          datePattern: 'YYYY-MM-DD',
          maxSize: '10m',
          maxFiles: `${config.logging.audit.max_days || 365}d`,
          zippedArchive: true,
        }),
      ],
    });
  }

  return { logger: loggerInstance, auditLogger: auditLoggerInstance };
}

export function getLogger() {
  if (!loggerInstance) {
    initLoggers();
  }
  return loggerInstance;
}

export function getAuditLogger() {
  if (!auditLoggerInstance) {
    initLoggers();
  }
  return auditLoggerInstance;
}

/**
 * Log de auditoria estruturado para compliance
 * @param {Object} entry - Entrada de auditoria
 * @param {string} entry.action - Ação realizada (ex: 'BID_PLACED', 'LOGIN', 'ERROR')
 * @param {string} entry.bidding_id - ID do pregão (opcional)
 * @param {string} entry.item_id - ID do item (opcional)
 * @param {number} entry.value_cents - Valor do lance em centavos (opcional)
 * @param {string} entry.strategy - Estratégia usada (opcional)
 * @param {Object} entry.metadata - Dados adicionais
 * @param {string} entry.result - 'success' | 'failure'
 * @param {string} entry.error - Mensagem de erro (se failure)
 */
export function auditLog(entry) {
  const audit = getAuditLogger();
  if (audit) {
    audit.info({
      ...entry,
      timestamp: new Date().toISOString(),
      pid: process.pid,
      hostname: process.env.HOSTNAME || 'unknown',
    });
  }
}

/**
 * Log de lance para auditoria
 */
export function auditBid(params) {
  auditLog({
    action: 'BID_PLACED',
    bidding_id: params.biddingId,
    item_id: params.itemId,
    value_cents: params.valueCents,
    strategy: params.strategy,
    metadata: {
      previous_lowest: params.previousLowest,
      decrement_cents: params.decrementCents,
      response_time_ms: params.responseTimeMs,
    },
    result: params.success ? 'success' : 'failure',
    error: params.error,
  });
}

/**
 * Log de autenticação
 */
export function auditAuth(params) {
  auditLog({
    action: params.action, // 'LOGIN', 'LOGOUT', 'SESSION_REFRESH', 'CERT_VALIDATION'
    metadata: {
      method: params.method, // 'certificate', 'govbr'
      subject: params.subject, // CNPJ/CPF
    },
    result: params.success ? 'success' : 'failure',
    error: params.error,
  });
}

/**
 * Log de erro do sistema
 */
export function auditError(params) {
  auditLog({
    action: 'SYSTEM_ERROR',
    metadata: {
      context: params.context,
      stack: params.stack,
    },
    result: 'failure',
    error: params.message,
  });
}