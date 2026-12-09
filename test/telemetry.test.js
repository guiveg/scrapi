// dic-26: pruebas del registro de peticiones y de las analíticas por lotes (esquema común con CRAFTS 3)
// ejecutar con: npm test

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Module = require('module');

const repo = path.resolve(__dirname, '..');
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrapi-telemetry-'));

// GA4 simulado: guarda cada lote recibido
const batches = [];
const ga = http.createServer((req, res) => {
	let body = '';
	req.on('data', chunk => body += chunk);
	req.on('end', () => {
		batches.push({ query: Object.fromEntries(new URL(req.url, 'http://localhost').searchParams), body: JSON.parse(body) });
		res.writeHead(204);
		res.end();
	});
});

let config;
test.before(async () => {
	await new Promise(resolve => ga.listen(0, '127.0.0.1', resolve));
	const configPath = path.join(workdir, 'config.js');
	fs.writeFileSync(configPath, `module.exports = ${JSON.stringify({
		gaMeasurementId: 'G-TEST', gaApiSecret: 'SECRET',
		gaURLbase: `http://127.0.0.1:${ga.address().port}/mp/collect`, gaFlushMs: 200
	})};\n`);
	const resolve = Module._resolveFilename;
	Module._resolveFilename = function (request, parent, ...rest) {
		if (parent?.filename?.startsWith(repo) && /(^|\/)data\/config$/.test(request))
			return configPath;
		return resolve.call(this, request, parent, ...rest);
	};
	config = require('../data/config');
});
test.after(() => new Promise(resolve => ga.close(resolve)));

// petición y respuesta de Express simuladas
function fakeReq({ routePath, query = {}, headers = {}, method = 'GET', url = '/x', apiId = 'worldclim' }) {
	return {
		method, originalUrl: url, path: url.split('?')[0], route: routePath ? { path: routePath } : undefined,
		params: { apiId }, query, quuid: 'r1', login: 'pepe', ip: '::ffff:127.0.0.1',
		get: name => headers[name.toLowerCase()]
	};
}

test('la línea "request" da el tipo, las IRIs, los rásteres leídos y los aciertos de la caché', () => {
	const { requestEntry, kindOf } = require('../js/requestLog');
	const req = fakeReq({ routePath: '/apis/:apiId/resources', query: { id: 'Pixel', iris: ['a', 'b', 'b', 'c'] } });
	const entry = requestEntry(req, { statusCode: 200, cachedResources: 1, rasterReads: 24 }, 12.345, kindOf(req));
	assert.deepStrictEqual(entry, {
		event: 'request', method: 'GET', url: '/x', status: 200, reqId: 'r1', user: 'pepe', clientIP: '127.0.0.1',
		apiId: 'worldclim', kind: 'resources', target: 'Pixel', iris: 3, rasters: 24, cacheHits: 1, cacheMisses: 2,
		timeMilliseconds: 12.35
	});
	const q = fakeReq({ routePath: '/apis/:apiId/query', query: { id: 'cellofpoint' }, headers: { 'x-crafts-depth': '1' } });
	const qentry = requestEntry(q, { statusCode: 200, cachedQuery: true, rasterReads: 0 }, 1, kindOf(q));
	assert.strictEqual(qentry.kind, 'query');
	assert.strictEqual(qentry.depth, 1);
	assert.deepStrictEqual([qentry.cacheHits, qentry.cacheMisses, qentry.rasters], [1, 0, undefined]);
	assert.strictEqual(kindOf(fakeReq({ routePath: '/' })), 'index');
});

test('los eventos de GA4 van por lotes con los mismos nombres que en CRAFTS 3', async () => {
	const { requestEntry, kindOf, analyticsParams } = require('../js/requestLog');
	const analytics = require('../js/analytics');
	assert.ok(analytics.enabled());
	const req = fakeReq({ routePath: '/apis/:apiId/resource', query: { id: 'Pixel', iri: 'a' } });
	const params = analyticsParams(requestEntry(req, { statusCode: 200, cachedResources: 0, rasterReads: 12 }, 30, kindOf(req)));
	assert.deepStrictEqual(params, { kind: 'resource', method: 'GET', status_code: 200, duration_ms: 30, api_id: 'worldclim',
		target: 'Pixel', num_iris: 1, cache_hits: 0, cache_misses: 1, raster_reads: 12 });
	for (let i = 0; i < 3; i++)
		analytics.track('cliente', params);
	await new Promise(resolve => setTimeout(resolve, 600));
	assert.strictEqual(batches.length, 1);
	assert.strictEqual(batches[0].query.measurement_id, config.gaMeasurementId);
	assert.strictEqual(batches[0].body.client_id, 'cliente');
	assert.strictEqual(batches[0].body.events.length, 3);
	assert.ok(batches[0].body.events.every(ev => ev.name === 'api_call' && ev.timestamp_micros > 0));
	// 25 eventos salen sin esperar
	for (let i = 0; i < 25; i++)
		analytics.track('otro', params);
	await new Promise(resolve => setTimeout(resolve, 100));
	assert.strictEqual(batches.at(-1).body.events.length, 25);
});
