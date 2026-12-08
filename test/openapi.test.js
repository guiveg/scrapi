// dic-26: pruebas de la especificación OpenAPI de cada API (GET /apis/{apiId}/openapi.json),
// de su documentación con Swagger UI (/apis/{apiId}/docs/) y de las rutas con el identificador en el camino
// se arranca el servidor con una configuración y unos usuarios de prueba en un directorio temporal
// ejecutar con: npm test

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const repo = path.resolve(__dirname, '..');
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrapi-openapi-'));

// configuración de prueba en lugar de data/config.js (que tiene credenciales y no está en el repositorio)
const configPath = path.join(workdir, 'config.js');
fs.writeFileSync(configPath, `module.exports = ${JSON.stringify({
	port: 0, userPath: 'users', apisPath: 'apis', dataPath: 'data',
	scheme: 'http', authority: 'localhost', prepath: '', trustProxy: false, rateLimit: null,
	usersFile: 'users.json', root: 'raiz', rootEmail: 'root@example.org',
	defaultOptions: {
		compactQueries: true, singletonArrays: 'collapse',
		cache: { maxSize: 64 * 1024 * 1024, ttl: 60 * 1000, ttlAutopurge: true, updateAgeOnGet: true },
		endpoints: { queryPostThreshold: 4096, maxConcurrentQueries: { defaultValue: 4, min: 1, max: 32 },
			resourcePage: { defaultValue: 100, min: 10, max: 300 }, limit: { defaultValue: 10000, min: 1000, max: 100000 } }
	}
})};\n`);
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
	if (parent?.filename?.startsWith(repo) && /(^|\/)data\/config$/.test(request))
		return configPath;
	return resolve.call(this, request, parent, ...rest);
};

// usuarios y APIs de prueba (las APIs del repositorio)
fs.mkdirSync(path.join(workdir, 'data'));
fs.mkdirSync(path.join(workdir, 'apis'));
const TOKENS = { read: 'lectura-worldclim', write: 'escritura-worldclim' };
fs.writeFileSync(path.join(workdir, 'data', 'users.json'), JSON.stringify({
	root: { login: 'root', password: 'raiz', email: 'root@example.org', created: '2026-12-08T00:00:00Z', apis: {
		worldclim: { created: '2026-12-08T00:00:00Z', readToken: TOKENS.read, writeToken: TOKENS.write },
		dasolidar: { created: '2026-12-08T00:00:00Z', readToken: 'lectura-dasolidar', writeToken: 'escritura-dasolidar' }
	} }
}));
// worldclim con la configuración del repositorio y dasolidar con la anterior a la sintaxis de plantillas
// de CRAFTS 3, que se migra al arrancar
fs.copyFileSync(path.join(repo, 'apis', 'worldclim.json'), path.join(workdir, 'apis', 'worldclim.json'));
fs.copyFileSync(path.join(repo, 'test', 'fixtures', 'dasolidar-old.json'), path.join(workdir, 'apis', 'dasolidar.json'));
process.chdir(workdir);

const apiManager = require('../js/apiManager');
const { app, initServer } = require('../scrapi');
const worldclim = JSON.parse(fs.readFileSync(path.join(repo, 'apis', 'worldclim.json')));

let server, base;
const basic = 'Basic ' + Buffer.from('root:raiz').toString('base64');
async function get(url, auth = basic) {
	const res = await fetch(base + url, { headers: auth != null ? { Authorization: auth } : {} });
	const text = await res.text();
	let data = text;
	try {
		data = JSON.parse(text);
	} catch {
		// HTML o JavaScript
	}
	return { status: res.status, data };
}

// especificación que swagger-ui-init.js da a Swagger UI: se ejecuta el fichero con un SwaggerUIBundle
// de mentira (falla si el JavaScript no es válido)
function initOptions(js) {
	const vm = require('vm');
	let received = null;
	const bundle = Object.assign(options => { received = options; return {}; }, { presets: { apis: {} }, plugins: { DownloadUrl: {} } });
	const context = { window: { location: { search: '', origin: 'http://localhost' } }, SwaggerUIBundle: bundle, SwaggerUIStandalonePreset: {} };
	vm.runInNewContext(js, context);
	context.window.onload();
	return { swaggerDoc: received?.spec };
}

test.before(async () => {
	await apiManager.init();
	initServer();
	server = app.listen(0);
	await new Promise(resolve => server.once('listening', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server?.close());

test('cada API tiene su especificación OpenAPI con sus plantillas y elementos', async () => {
	const { status, data: spec } = await get('/apis/worldclim/openapi.json');
	assert.equal(status, 200, JSON.stringify(spec));
	assert.equal(spec.openapi, '3.0.3');
	assert.deepEqual(spec.servers, [{ url: '/apis/worldclim' }]);
	// lo que lee CRAFTS al publicar una API que compone con ésta
	const ids = prefix => Object.keys(spec.paths).filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length));
	assert.deepEqual(ids('/query/'), worldclim.queryTemplates.map(q => q.id));
	assert.deepEqual(ids('/resource/'), worldclim.model.map(m => m.id));
	// parámetros de una plantilla, con su tipo y si son obligatorios
	const pars = Object.fromEntries(spec.paths['/query/pixelvaluesofapoint'].get.parameters.map(p => [p.name, p]));
	assert.equal(pars.lat.required, true);
	assert.equal(pars.lat.schema.type, 'number');
	assert.equal(pars.year.required, false);
	assert.equal(pars.year.schema.type, 'integer');
	assert.deepEqual(pars.raster.schema, { type: 'array', items: { type: 'string', description: 'IRI' }, minItems: 1 });
	assert.deepEqual(spec.paths['/query/pixelvaluesofapoint'].get.responses['200'].content['application/json'].schema.properties.head.properties.vars.items.enum,
		['value', 'month', 'pixel', 'raster', 'var', 'cell', 'grid']);
	// esquema de los recursos de un elemento, con los campos de la plantilla del conjunto de datos
	assert.ok(spec.components.schemas.Raster.properties.isClimate);
	assert.equal(spec.components.schemas.Variable.properties.unit.type, 'string');
	// las IRIs llevan el patrón del conjunto de datos y la lista de recursos su límite
	// el patrón de las IRIs va en la descripción (con "pattern", Swagger UI inventaría IRIs de ejemplo)
	const iri = spec.paths['/resource/Variable'].get.parameters[0];
	assert.equal(iri.schema.pattern, undefined);
	assert.match(iri.description, /Variable_/);
	// la lista de recursos lleva su límite y los prefijos ns y nspref
	const list = spec.paths['/resources/Pixel'].get.parameters;
	assert.equal(list[0].schema.maxItems, 300);
	assert.deepEqual(list.map(p => p.name), ['iris', 'ns', 'nspref']);
	// cada conjunto de datos da sus esquemas
	const dasolidar = await get('/apis/dasolidar/openapi.json');
	assert.equal(dasolidar.status, 200);
	assert.ok(dasolidar.data.components.schemas.Raster.properties.startYear);
});

test('la especificación pide las mismas credenciales que la API', async () => {
	assert.equal((await get('/apis/worldclim/openapi.json', `Bearer ${TOKENS.read}`)).status, 200);
	assert.equal((await get('/apis/worldclim/openapi.json', 'Bearer otro-token')).status, 401);
	assert.equal((await get('/apis/worldclim/openapi.json', `Bearer lectura-dasolidar`)).status, 401);
	assert.equal((await get('/apis/worldclim/openapi.json', null)).status, 401);
	assert.equal((await get('/apis/noexiste/openapi.json')).status, 404);
});

test('cada API tiene su documentación interactiva en /apis/{apiId}/docs/', async () => {
	const page = await get('/apis/worldclim/docs/', null);
	assert.equal(page.status, 200);
	assert.match(String(page.data), /swagger-ui/);
	const init = await get('/apis/worldclim/docs/swagger-ui-init.js', null);
	assert.equal(init.status, 200);
	assert.match(String(init.data), /\/query\/pixelvaluesofapoint/);
	// el JavaScript generado es válido y lleva la especificación tal cual (con los "$" de los patrones)
	const options = initOptions(String(init.data));
	assert.deepEqual(options.swaggerDoc, apiManager.apiSpec('worldclim'));
	assert.equal((await get('/apis/noexiste/docs/', null)).status, 404);
	// la documentación de SCRAPI sigue teniendo la suya, que anuncia la de cada API
	const scrapi = await get('/docs/swagger-ui-init.js', null);
	assert.equal(scrapi.status, 200);
	assert.ok(initOptions(String(scrapi.data)).swaggerDoc.paths['/apis/{apiId}/docs/']);
	assert.match(String(scrapi.data), /\/apis\/\{apiId\}\/docs\//);
	assert.doesNotMatch(String(scrapi.data), /\/query\/pixelvaluesofapoint/);
});

test('las rutas con el identificador en el camino equivalen a las de ?id=', async () => {
	const iri = encodeURIComponent('http://climate.gsic.uva.es/data/Variable_tmax');
	const alias = await get(`/apis/worldclim/resource/Variable?iri=${iri}`);
	const plain = await get(`/apis/worldclim/resource?id=Variable&iri=${iri}`);
	assert.equal(alias.status, 200, JSON.stringify(alias.data));
	assert.deepEqual(alias.data, plain.data);
	const prefixed = await get(`/apis/worldclim/resources/Variable?iris=wcd:Variable_tmax&ns=${encodeURIComponent('http://climate.gsic.uva.es/data/')}&nspref=wcd`);
	assert.equal(prefixed.status, 200, JSON.stringify(prefixed.data));
	assert.deepEqual(prefixed.data, [plain.data]);
	const query = await get('/apis/worldclim/query/variables');
	assert.equal(query.status, 200, JSON.stringify(query.data));
	assert.deepEqual(query.data, (await get('/apis/worldclim/query?id=variables')).data);
});

test('las especificaciones son OpenAPI 3 válidas', async () => {
	const express = require('express');
	const openApiValidator = require('express-openapi-validator');
	for (const apiId of ['worldclim', 'dasolidar']) {
		const spec = apiManager.apiSpec(apiId);
		// el validador comprueba la especificación contra el esquema de OpenAPI 3 en la primera petición
		const mini = express();
		mini.use(openApiValidator.middleware({ apiSpec: spec, validateRequests: true, validateSecurity: false }));
		mini.get('/apis/:apiId/query/:queryId', (req, res) => res.json({ ok: true }));
		mini.use((err, req, res, next) => res.status(err.status ?? 500).json({ message: err.message }));
		const srv = mini.listen(0);
		await new Promise(resolve => srv.once('listening', resolve));
		const res = await fetch(`http://127.0.0.1:${srv.address().port}/apis/${apiId}/query/grids`);
		srv.close();
		assert.equal(res.status, 200, `${apiId}: ${JSON.stringify(await res.json())}`);
	}
});

test('al arrancar, las plantillas anteriores se migran y la configuración previa queda en .bak', () => {
	const saved = JSON.parse(fs.readFileSync(path.join(workdir, 'apis', 'dasolidar.json')));
	assert.deepEqual(saved, JSON.parse(fs.readFileSync(path.join(repo, 'apis', 'dasolidar.json'))));
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(workdir, 'apis', 'dasolidar.json.bak'))),
		JSON.parse(fs.readFileSync(path.join(repo, 'test', 'fixtures', 'dasolidar-old.json'))));
	assert.equal(fs.existsSync(path.join(workdir, 'apis', 'worldclim.json.bak')), false);
});

test('la consulta equivalente de la respuesta sale de la plantilla con la sintaxis nueva', async () => {
	const { Parser } = require('sparqljs');
	const variable = 'http://climate.gsic.uva.es/data/Variable_tmax';
	const { status, data } = await get(`/apis/worldclim/query/rasters?var=${encodeURIComponent(variable)}&year=2015&isClimate=true`);
	assert.equal(status, 200, JSON.stringify(data));
	new Parser().parse(data.query);
	assert.match(data.query, /VALUES \?var \{\s*<http:\/\/climate\.gsic\.uva\.es\/data\/Variable_tmax>\s*\}/);
	assert.match(data.query, /year\(\?sd\) <= 2015/);
	assert.ok(data.results.bindings.length > 0);
});

test('PUT admite configuraciones con la sintaxis anterior y las guarda migradas', async () => {
	const old = JSON.parse(fs.readFileSync(path.join(repo, 'test', 'fixtures', 'worldclim-old.json')));
	const res = await fetch(base + '/apis/worldclim', { method: 'PUT', headers: { Authorization: basic, 'Content-Type': 'application/json' }, body: JSON.stringify(old) });
	assert.equal(res.status, 200, await res.text());
	const saved = JSON.parse(fs.readFileSync(path.join(workdir, 'apis', 'worldclim.json')));
	assert.deepEqual(saved.queryTemplates, worldclim.queryTemplates);
});
