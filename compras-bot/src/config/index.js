import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../..');

/**
 * Carrega e mescla configurações base + local + variáveis de ambiente
 */
export function loadConfig() {
  const basePath = path.join(PROJECT_ROOT, 'config.yaml');
  const localPath = path.join(PROJECT_ROOT, 'config.local.yaml');

  let config = {};

  // 1. Carregar config base
  if (fs.existsSync(basePath)) {
    const baseContent = fs.readFileSync(basePath, 'utf8');
    config = yaml.parse(baseContent) || {};
  }

  // 2. Mesclar config local (sobrescreve)
  if (fs.existsSync(localPath)) {
    const localContent = fs.readFileSync(localPath, 'utf8');
    const localConfig = yaml.parse(localContent) || {};
    config = deepMerge(config, localConfig);
  }

  // 3. Substituir variáveis de ambiente ${VAR} ou $VAR
  config = substituteEnvVars(config);

  // 4. Validar configuração crítica
  validateConfig(config);

  // 5. Resolver caminhos relativos
  config = resolvePaths(config);

  return config;
}

/**
 * Deep merge de objetos
 */
function deepMerge(target, source) {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      result[key] = deepMerge(target[key] || {}, source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

/**
 * Substitui ${VAR} ou $VAR por process.env.VAR
 */
function substituteEnvVars(obj) {
  if (typeof obj === 'string') {
    return obj.replace(/\$\{([^}]+)\}|\$([A-Z_][A-Z0-9_]*)/g, (match, braced, unbraced) => {
      const varName = braced || unbraced;
      return process.env[varName] || match;
    });
  }
  if (Array.isArray(obj)) {
    return obj.map(substituteEnvVars);
  }
  if (obj && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = substituteEnvVars(value);
    }
    return result;
  }
  return obj;
}

/**
 * Valida configurações obrigatórias
 */
function validateConfig(config) {
  const errors = [];

  // Verificar certificado ou Gov.br
  const hasCert = config.certificate?.path && fs.existsSync(path.resolve(PROJECT_ROOT, config.certificate.path));
  const hasGovbr = config.govbr?.enabled && config.govbr.cpf && config.govbr.password;

  if (!hasCert && !hasGovbr) {
    errors.push('Nenhum método de autenticação configurado: certificado A1 (certificate.path) OU Gov.br (govbr.enabled=true)');
  }

  if (hasCert && !config.certificate.password) {
    errors.push('Senha do certificado (certificate.password) é obrigatória');
  }

  if (config.govbr?.enabled && config.govbr.totp_secret && !isValidBase32(config.govbr.totp_secret)) {
    errors.push('TOTP secret deve ser Base32 válido');
  }

  // Validar porta
  if (config.server?.port && (config.server.port < 1 || config.server.port > 65535)) {
    errors.push('Porta inválida (1-65535)');
  }

  // Validar intervalos de lance
  if (config.bidding?.min_interval_ms && config.bidding.min_interval_ms < 1000) {
    errors.push('bidding.min_interval_ms deve ser >= 1000ms (respeite limites do portal)');
  }

  if (errors.length > 0) {
    throw new Error(`Configuração inválida:\n- ${errors.join('\n- ')}`);
  }
}

function isValidBase32(str) {
  return /^[A-Z2-7]+=*$/i.test(str.replace(/\s/g, ''));
}

/**
 * Resolve caminhos relativos para absolutos
 */
function resolvePaths(config) {
  const resolve = (p) => {
    if (!p) return p;
    if (path.isAbsolute(p)) return p;
    return path.resolve(PROJECT_ROOT, p);
  };

  if (config.certificate?.path) {
    config.certificate.path = resolve(config.certificate.path);
  }
  if (config.logging?.dir) {
    config.logging.dir = resolve(config.logging.dir);
  }
  if (config.logging?.audit?.dir) {
    config.logging.audit.dir = resolve(config.logging.audit.dir);
  }
  if (config.database?.path) {
    config.database.path = resolve(config.database.path);
  }
  if (config.database?.backup_dir) {
    config.database.backup_dir = resolve(config.database.backup_dir);
  }

  return config;
}

// Exportar config carregado (singleton)
let cachedConfig = null;
export function getConfig() {
  if (!cachedConfig) {
    cachedConfig = loadConfig();
  }
  return cachedConfig;
}

export function reloadConfig() {
  cachedConfig = loadConfig();
  return cachedConfig;
}