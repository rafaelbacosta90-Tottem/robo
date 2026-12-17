import https from 'https';
import { getConfig } from '../config/index.js';
import { getLogger, auditAuth } from '../utils/logger.js';
import { getCertificateAuth, resetCertificateAuth } from './certificate.js';
import { getGovBrAuth, resetGovBrAuth } from './govbr.js';

const logger = getLogger();

let currentAuth = null;
let currentMethod = null;

/**
 * Factory de autenticação - escolhe certificado A1 ou Gov.br
 */
export async function getAuth() {
  if (currentAuth) {
    // Verificar se certificado ainda válido
    if (currentMethod === 'certificate') {
      const certAuth = currentAuth;
      if (!certAuth.isValid()) {
        logger.warn('Certificado expirado, recarregando...');
        resetCertificateAuth();
        currentAuth = null;
      } else {
        return currentAuth;
      }
    } else {
      return currentAuth;
    }
  }

  const config = getConfig();

  // Prioridade 1: Certificado A1 (mTLS) - mais estável
  if (config.certificate?.path) {
    try {
      currentAuth = await getCertificateAuth();
      currentMethod = 'certificate';
      logger.info('Autenticação via Certificado A1 (mTLS)');
      return currentAuth;
    } catch (e) {
      logger.error({ error: e.message }, 'Falha ao carregar certificado A1');
      auditAuth({
        action: 'CERT_VALIDATION',
        method: 'certificate',
        success: false,
        error: e.message,
      });
      // Cair para Gov.br se habilitado
    }
  }

  // Prioridade 2: Gov.br (Bearer/Cookies)
  if (config.govbr?.enabled) {
    try {
      currentAuth = await getGovBrAuth();
      currentMethod = 'govbr';
      logger.info('Autenticação via Gov.br (Bearer/Cookies)');
      return currentAuth;
    } catch (e) {
      logger.error({ error: e.message }, 'Falha na autenticação Gov.br');
      auditAuth({
        action: 'LOGIN',
        method: 'govbr',
        success: false,
        error: e.message,
      });
    }
  }

  throw new Error('Nenhum método de autenticação disponível. Configure certificado A1 ou Gov.br.');
}

/**
 * Retorna agente HTTPS (para certificado) ou instância axios (para Gov.br)
 */
export async function getHttpClient() {
  const auth = await getAuth();

  if (currentMethod === 'certificate') {
    return {
      type: 'certificate',
      httpsAgent: auth.getHttpsAgent(),
      baseURL: getConfig().portal.base_url,
    };
  } else {
    const axiosInstance = await auth.getAxiosInstance();
    return {
      type: 'govbr',
      axios: axiosInstance,
      baseURL: getConfig().portal.base_url,
    };
  }
}

/**
 * Faz requisição HTTP unificada (abstrai certificado vs Gov.br)
 */
export async function request(options) {
  const client = await getHttpClient();
  const portalConfig = getConfig().portal;

  const url = options.url.startsWith('http') ? options.url : `${client.baseURL}${options.url}`;
  const method = (options.method || 'GET').toLowerCase();
  const headers = {
    ...portalConfig.headers,
    ...options.headers,
  };

  let response;

  if (client.type === 'certificate') {
    // Usar https nativo com agente mTLS
    response = await httpsRequest(client.httpsAgent, url, method, options.data, headers);
  } else {
    // Usar axios com cookies/token
    response = await client.axios.request({
      url,
      method,
      data: options.data,
      headers,
    });
  }

  return response;
}

/**
 * Requisição HTTPS nativa com agente mTLS
 */
function httpsRequest(agent, url, method, data, headers) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || 443,
      path: parsedUrl.pathname + parsedUrl.search,
      method: method.toUpperCase(),
      agent,
      headers: {
        ...headers,
        Host: parsedUrl.hostname,
        'Content-Type': 'application/json',
        'Content-Length': data ? Buffer.byteLength(JSON.stringify(data)) : 0,
      },
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        let parsedBody;
        try {
          parsedBody = body ? JSON.parse(body) : null;
        } catch {
          parsedBody = body;
        }
        resolve({
          status: res.statusCode,
          data: parsedBody,
          headers: res.headers,
        });
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });

    if (data) {
      req.write(JSON.stringify(data));
    }
    req.end();
  });
}

export function getAuthMethod() {
  return currentMethod;
}

export function resetAuth() {
  currentAuth = null;
  currentMethod = null;
  resetCertificateAuth();
  resetGovBrAuth();
}