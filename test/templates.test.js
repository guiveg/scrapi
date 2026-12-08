// dic-26: pruebas de las plantillas de consultas con la sintaxis de CRAFTS 3 (js/queryTemplate.js),
// de su migración (js/templateMigrator.js) y de las plantillas de las APIs del repositorio
// ejecutar con: npm test

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Parser } = require('sparqljs');

const queryTemplate = require('../js/queryTemplate');
const templateMigrator = require('../js/templateMigrator');

const repo = path.resolve(__dirname, '..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(repo, file), 'utf8'));
const sparql = (template, parameters, values) => queryTemplate.toSparql({ template, parameters }, values);
const parseSparql = text => new Parser().parse(text);

// valores de prueba de una plantilla: todos los parámetros (las listas con dos valores) y sólo los obligatorios
function testValues(qt) {
	const all = {};
	const required = {};
	for (const par of qt.parameters) {
		const base = par.type.replace('[]', '');
		const value = base === 'iri' ? 'http://example.org/a' : base === 'string' ? 'POLYGON((0 0, 1 0, 1 1, 0 0))' : base === 'boolean' ? true : 3;
		all[par.label] = par.type.endsWith('[]') ? [value, base === 'iri' ? 'http://example.org/b' : value] : value;
		if (par.optional !== true)
			required[par.label] = all[par.label];
	}
	return [all, required];
}

test('{{x}} da el término completo según el tipo', () => {
	const parameters = [
		{ label: 'g', type: 'iri' }, { label: 'v', type: 'iri[]' }, { label: 's', type: 'string' },
		{ label: 'n', type: 'number' }, { label: 'i', type: 'integer' }, { label: 'b', type: 'boolean' }
	];
	const text = sparql('SELECT * WHERE { VALUES ?g { {{g}} } VALUES ?v { {{v}} } FILTER(?s = {{s}} && ?n < {{n}} && ?i = {{i}} && ?b = {{b}}) }',
		parameters, { g: 'http://ex.org/g', v: ['http://ex.org/1', 'http://ex.org/2'], s: 'a "b"\nc', n: -3.5, i: 7, b: false });
	assert.equal(text, 'SELECT * WHERE { VALUES ?g { <http://ex.org/g> } VALUES ?v { <http://ex.org/1> <http://ex.org/2> } ' +
		'FILTER(?s = "a \\"b\\"\\nc" && ?n < -3.5 && ?i = 7 && ?b = false) }');
	parseSparql(text);
	// dentro de una IRI, el valor codificado
	assert.equal(sparql('SELECT * WHERE { ?s ?p <http://ex.org/{{s}}/{{i}}> }', parameters, { s: 'a b/c', i: 2 }),
		'SELECT * WHERE { ?s ?p <http://ex.org/a%20b%2Fc/2> }');
});

test('las secciones sólo deciden si un trozo va o no', () => {
	const parameters = [{ label: 'year', type: 'integer', optional: true }, { label: 'isClimate', type: 'boolean', optional: true }];
	const template = 'SELECT * WHERE { ?r ?p ?o {{#isClimate}}. ?r a <http://ex.org/C>{{/isClimate}} {{#year}}FILTER(?y = {{year}}){{/year}}{{^year}}FILTER(?y > 0){{/year}} }';
	assert.equal(sparql(template, parameters, { year: 2015, isClimate: true }),
		'SELECT * WHERE { ?r ?p ?o . ?r a <http://ex.org/C> FILTER(?y = 2015) }');
	assert.equal(sparql(template, parameters, { isClimate: false }), 'SELECT * WHERE { ?r ?p ?o  FILTER(?y > 0) }');
});

test('la sintaxis anterior y los huecos mal puestos se rechazan', () => {
	const parameters = [{ label: 'g', type: 'iri' }, { label: 's', type: 'string' }, { label: 'v', type: 'iri[]' }];
	const fails = (template, pattern) => assert.throws(() => sparql(template, parameters, { g: 'http://ex.org/g', s: 'x', v: ['http://ex.org/v'] }), pattern);
	fails('SELECT * WHERE { ?s ?p <{{{g}}}> }', /not allowed; use \{\{g\}\}/);
	fails('SELECT * WHERE { VALUES ?v { {{#v}}<{{.}}>{{/v}} } }', /do not iterate/);
	fails('SELECT * WHERE { ?s ?p <{{g}}> }', /without "<" and ">"/);
	fails('SELECT * WHERE { ?s ?p "a {{s}}" }', /inside a literal/);
	fails('SELECT * WHERE { ?s ?p {{otro}} }', /not a parameter/);
	assert.throws(() => queryTemplate.parse('{{#a}}sin cerrar'), /wrong Mustache syntax/);
});

test('el migrador pasa las plantillas anteriores a la sintaxis nueva', () => {
	const qt = {
		id: 'q',
		parameters: [
			{ label: 'grid', type: 'iri', optional: true }, { label: 'var', type: 'iri[]', optional: true },
			{ label: 'year', type: 'integer', optional: true }, { label: 'polygon', type: 'string' },
			{ label: 'isUTM', type: 'boolean' }, { label: 'name', type: 'string' }
		],
		template: 'SELECT * WHERE { {{#grid}}VALUES ?grid { <{{{grid}}}> }{{/grid}}\n' +
			'  {{^var}}#{{/var}}VALUES ?var { {{#var}} <{{{.}}}>{{/var}} }\n' +
			'  {{#year}}FILTER (year(?sd) <= {{.}}){{/year}}\n' +
			'  FILTER(geof:sfContains("{{{polygon}}}"^^geo:wktLiteral, ?wkt))\n' +
			'  FILTER(geof:sfIntersects(?w, "{{#isUTM}}<http://www.opengis.net/def/crs/EPSG/0/25830> {{/isUTM}}{{{polygon}}}"^^<http://www.opengis.net/ont/geosparql#wktLiteral>))\n' +
			'  ?s ?p "{{name}}" }'
	};
	const { qt: migrated, notes } = templateMigrator.migrateTemplate(qt, 'q');
	assert.equal(migrated.template, 'SELECT * WHERE { {{#grid}}VALUES ?grid { {{grid}} }{{/grid}}\n' +
		'  {{^var}}#{{/var}}VALUES ?var { {{#var}} {{var}}{{/var}} }\n' +
		'  {{#year}}FILTER (year(?sd) <= {{year}}){{/year}}\n' +
		'  FILTER(geof:sfContains({{polygon}}^^geo:wktLiteral, ?wkt))\n' +
		'  FILTER(geof:sfIntersects(?w, STRDT(CONCAT({{#isUTM}}"<http://www.opengis.net/def/crs/EPSG/0/25830> ", {{/isUTM}}{{polygon}}, ""), <http://www.opengis.net/ont/geosparql#wktLiteral>)))\n' +
		'  ?s ?p {{name}} }');
	assert.ok(notes.some(note => note.includes('placeholders updated')));
	// idempotente
	assert.equal(templateMigrator.migrateTemplate(migrated, 'q').qt, migrated);
	// la consulta resultante es SPARQL válido, con y sin los parámetros opcionales
	const prefixes = 'PREFIX geof: <http://www.opengis.net/def/function/geosparql/> PREFIX geo: <http://www.opengis.net/ont/geosparql#>\n';
	for (const values of testValues(migrated)) {
		values.isUTM = false;
		parseSparql(prefixes + queryTemplate.toSparql(migrated, values));
	}
	const utm = queryTemplate.toSparql(migrated, { polygon: 'POLYGON((0 0))', isUTM: true });
	assert.match(utm, /STRDT\(CONCAT\("<http:\/\/www\.opengis\.net\/def\/crs\/EPSG\/0\/25830> ", "POLYGON\(\(0 0\)\)", ""\)/);
});

test('las APIs del repositorio ya están migradas y dan SPARQL válido', () => {
	const modelValidator = require('../js/modelValidator');
	for (const apiId of ['worldclim', 'dasolidar']) {
		const config = readJson(`apis/${apiId}.json`);
		// migrar las configuraciones anteriores da exactamente las del repositorio
		const old = readJson(`test/fixtures/${apiId}-old.json`);
		const { config: migrated, changed } = templateMigrator.migrateApiConfig(old);
		assert.ok(changed);
		assert.deepEqual(migrated, config);
		assert.equal(templateMigrator.migrateApiConfig(config).changed, false);
		// la validación de la API acepta sus plantillas
		const dataset = readJson(`data/${apiId === 'worldclim' ? 'worldClimConfig' : 'dasolidarConfig'}.json`);
		const endpointsById = Object.fromEntries(config.endpoints.map(ep => [ep.id, ep]));
		modelValidator.validateApi({ config, endpointsById }, dataset);
		// cada plantilla da SPARQL válido con todos los parámetros y sólo con los obligatorios
		for (const qt of config.queryTemplates) {
			for (const values of testValues(qt))
				assert.doesNotThrow(() => parseSparql(queryTemplate.toSparql(qt, values)), `${apiId}: ${qt.id}`);
		}
	}
});

test('la validación de APIs rechaza plantillas con la sintaxis anterior', () => {
	const modelValidator = require('../js/modelValidator');
	const old = readJson('test/fixtures/worldclim-old.json');
	const dataset = readJson('data/worldClimConfig.json');
	const endpointsById = Object.fromEntries(old.endpoints.map(ep => [ep.id, ep]));
	assert.throws(() => modelValidator.validateApi({ config: old, endpointsById }, dataset), /Wrong template in queryTemplates/);
});

test('los parámetros de lista llegan siempre como arrays y con sus valores convertidos', () => {
	const modelValidator = require('../js/modelValidator');
	const qt = { id: 'q', parameters: [{ label: 'v', type: 'iri[]', optional: true }, { label: 'n', type: 'integer[]', optional: true }, { label: 'b', type: 'boolean' }] };
	const pars = { v: 'http://ex.org/1', n: ['1', '2'], b: 'TRUE' };
	modelValidator.validateQuery(qt, pars);
	assert.deepEqual(pars, { v: ['http://ex.org/1'], n: [1, 2], b: true });
});
