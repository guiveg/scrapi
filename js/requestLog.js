// Registro de cada petición y su evento de analíticas (dic-26: esquema común con CRAFTS 3)
// - una línea "request" por petición, plana: qué se pidió, a quién, cómo acabó, cuántos rásteres
//   leyó y cuántas búsquedas en la caché acertaron
// - un evento "api_call" para GA4 con los mismos datos, sin lo personal
// - el token no se guarda (sólo un hash corto), la IP sale de req.ip (respeta "trust proxy") y el
//   id anónimo de analíticas usa HMAC con clave diaria
const responseTime = require('response-time');

const logger = require('./logger');
const util = require('./util');
const analytics = require('./analytics');

// profundidad que trae una petición de otro CRAFTS que compone esta API (cabecera X-Crafts-Depth)
const DEPTH_HEADER = 'X-Crafts-Depth';
function depthOf(req) {
	const depth = Number.parseInt(req.get?.(DEPTH_HEADER) ?? '', 10);
	return Number.isInteger(depth) && depth > 0 && depth <= 100 ? depth : 0;
}

// tipo de petición, por la ruta de Express (no por la URL); null si no se registra en analíticas
const KINDS = {
	'/users': 'users',
	'/users/:login/:actKey': 'activation',
	'/users/:login': 'user',
	'/apis': 'apis',
	'/apis/:apiId': 'api',
	'/apis/:apiId/openapi.json': 'openapi',
	'/apis/:apiId/tokens': 'tokens',
	'/apis/:apiId/cleanCache': 'cache',
	'/apis/:apiId/resource': 'resource',
	'/apis/:apiId/resources': 'resources',
	'/apis/:apiId/query': 'query'
};
function kindOf(req) {
	const routePath = req.route?.path;
	if (routePath != null)
		return routePath === '/' ? 'index' : KINDS[routePath] ?? null;
	return null;
}

// número de IRIs pedidas (distintas, como las resuelve SCRAPI)
function irisOf(req, kind) {
	if (kind === 'resource')
		return req.query?.iri != null ? 1 : undefined;
	if (kind === 'resources' && req.query?.iris != null)
		return Array.isArray(req.query.iris) ? new Set(req.query.iris).size : 1;
	return undefined;
}

// línea del registro (los contadores a cero no se escriben)
function requestEntry(req, res, time, kind) {
	const entry = {
		event: 'request',
		method: req.method,
		url: req.originalUrl,
		status: res.statusCode
	};
	if (req.quuid != null)
		entry.reqId = req.quuid;
	if (req.login != null)
		entry.user = req.login;
	if (req.token != null)
		entry.token = util.shortHash(req.token);
	if (req.ip != null)
		entry.clientIP = req.ip.replace(/^::ffff:/, '');
	if (req.params?.apiId != null)
		entry.apiId = req.params.apiId;
	if (kind != null)
		entry.kind = kind;
	if (req.query?.id != null && typeof req.query.id === 'string')
		entry.target = req.query.id;
	const iris = irisOf(req, kind);
	if (iris != null)
		entry.iris = iris;
	const depth = depthOf(req);
	if (depth > 0)
		entry.depth = depth;
	if (res.errorMessage != null)
		entry.error = res.errorMessage;
	if (res.loc != null)
		entry.location = res.loc;
	if (res.rasterReads > 0)
		entry.rasters = res.rasterReads;
	// búsquedas en la caché: los recursos pedidos (los que no estaban se calcularon) o la consulta
	if (res.cachedResources != null && iris != null) {
		entry.cacheHits = res.cachedResources;
		entry.cacheMisses = Math.max(0, iris - res.cachedResources);
	}
	else if (res.cachedQuery != null) {
		entry.cacheHits = res.cachedQuery ? 1 : 0;
		entry.cacheMisses = res.cachedQuery ? 0 : 1;
	}
	entry.timeMilliseconds = Number(time.toFixed(2));
	return entry;
}

// evento de GA4 (dimensiones: kind, method, api_id, target, status_code; el resto son métricas)
function analyticsParams(entry) {
	const params = { kind: entry.kind, method: entry.method, status_code: entry.status, duration_ms: Math.round(entry.timeMilliseconds) };
	if (entry.apiId != null)
		params.api_id = entry.apiId;
	if (entry.target != null)
		params.target = entry.target.slice(0, 100);
	const metrics = {
		num_iris: entry.iris,
		cache_hits: entry.cacheHits,
		cache_misses: entry.cacheMisses,
		raster_reads: entry.rasters
	};
	for (const [name, value] of Object.entries(metrics)) {
		if (value != null)
			params[name] = value;
	}
	return params;
}

function logRequest(req, res, time) {
	if (req.path === '/favicon.ico')
		return;
	const kind = kindOf(req);
	const entry = requestEntry(req, res, time, kind);
	const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
	logger.log({ level, ...entry });

	// analíticas: no las peticiones que vienen de otro CRAFTS (las cuenta el que llama)
	if (kind == null || entry.depth != null || !analytics.enabled())
		return;
	// id anónimo: usuario, token + IP o IP; con HMAC de clave diaria, no reversible
	const clientId = req.login != null ? util.anonId(req.login)
		: req.token != null ? util.anonId(req.token + entry.clientIP)
		: util.anonId(entry.clientIP);
	analytics.track(clientId, analyticsParams(entry));
}

// el registro nunca debe romper una respuesta
const middleware = responseTime((req, res, time) => {
	try {
		logRequest(req, res, time);
	} catch (error) {
		try {
			logger.error('Could not log a request', { event: 'error', error: error.message });
		} catch { /* nada más que hacer */ }
	}
});

module.exports = { middleware, kindOf, requestEntry, analyticsParams, depthOf };
