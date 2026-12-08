// dic-26: especificación OpenAPI de una API concreta, generada desde su configuración y la de su conjunto de datos
// (adaptada de CRAFTS 3). Se sirve en GET /apis/{apiId}/openapi.json y con Swagger UI en /apis/{apiId}/docs/.
// Cada plantilla de consulta es una operación con sus parámetros, y cada elemento del modelo tiene sus
// operaciones de lectura con el esquema de sus recursos (sacado de la plantilla del conjunto de datos).
// Usa las rutas con el identificador en el camino (/query/{queryId}, /resource/{elementId} y
// /resources/{elementId}), equivalentes a las de ?id=; CRAFTS lee estas rutas para comprobar al publicar
// qué plantillas y elementos ofrece una API de SCRAPI
const config = require('../data/config');

const PARAMETER_SCHEMAS = {
	iri: { type: 'string', description: 'IRI' },
	string: { type: 'string' },
	number: { type: 'number' },
	integer: { type: 'integer' },
	boolean: { type: 'boolean' }
};
// tipos de los campos de las plantillas de recursos de los conjuntos de datos (data/*Config.json)
const FIELD_SCHEMAS = {
	string: { type: 'string' },
	number: { type: 'number' },
	json: { description: 'JSON value' },
	expr: { description: 'Computed value' },
	raster: { description: 'Value read from the raster' }
};

const ERROR = { $ref: '#/components/responses/Error' };
const errors = codes => Object.fromEntries(codes.map(code => [String(code), ERROR]));

function parameterOf(par) {
	const isList = par.type.endsWith('[]');
	const base = { ...PARAMETER_SCHEMAS[par.type.replace('[]', '')] };
	const schema = isList ? { type: 'array', items: base, minItems: 1 } : base;
	const out = {
		name: par.label,
		in: 'query',
		required: par.optional !== true,
		schema
	};
	if (isList) {
		out.style = 'form';
		out.explode = true;
	}
	if (par.description != null)
		out.description = par.description;
	return out;
}

// variables de la respuesta de una plantilla (formato de resultados SPARQL en JSON)
// (en SCRAPI las variables son cadenas; se aceptan también objetos con "label", como en CRAFTS)
function queryResponseSchema(qtemp) {
	const variables = (qtemp.variables ?? []).map(v => typeof v === 'string' ? v : v.label);
	const binding = { type: 'object', properties: { type: { type: 'string' }, value: { type: 'string' }, datatype: { type: 'string' }, 'xml:lang': { type: 'string' } } };
	return {
		type: 'object',
		properties: {
			head: { type: 'object', properties: { vars: { type: 'array', items: { type: 'string', ...(variables.length > 0 ? { enum: variables } : {}) } } } },
			results: { type: 'object', properties: { bindings: { type: 'array', items: {
				type: 'object',
				...(variables.length > 0 ? { properties: Object.fromEntries(variables.map(v => [v, binding])) } : {}),
				additionalProperties: binding
			} } } },
			query: { type: 'string', description: 'The query that was run' }
		},
		required: ['head', 'results', 'query']
	};
}

// esquema de los recursos de un elemento, con los campos de su plantilla en el conjunto de datos
function elementSchema(melData) {
	const properties = { iri: { type: 'string', description: 'IRI' } };
	for (const [field, def] of Object.entries(melData?.template ?? {}))
		if (field !== 'iri')
			properties[field] = { ...(FIELD_SCHEMAS[def.type] ?? {}) };
	return { type: 'object', properties, required: ['iri'], additionalProperties: true };
}

// descripción de las IRIs de un elemento, con la expresión regular del conjunto de datos si la tiene
// (va en la descripción y no como "pattern": Swagger UI generaría con él IRIs de ejemplo sin sentido,
// y las IRIs abreviadas con "nspref" no lo cumplirían)
function iriDescription(melData, what) {
	return typeof melData?.regex === 'string' ? `${what}. Pattern: \`${melData.regex}\`` : what;
}

// dataset: configuración del conjunto de datos de la API (data/*Config.json), o null
function buildSpec(api, dataset) {
	const conf = api.config;
	const paths = {};
	const schemas = {};
	const security = [{ BearerAuth: [] }, { BasicAuth: [] }];
	const maxIris = config.defaultOptions?.endpoints?.resourcePage?.max ?? 300;

	// plantillas de consulta
	for (const qtemp of conf.queryTemplates ?? []) {
		paths[`/query/${qtemp.id}`] = { get: {
			operationId: `query_${qtemp.id}`,
			tags: ['queries'],
			summary: `Query ${qtemp.id}`,
			...(qtemp.description != null ? { description: qtemp.description } : {}),
			security,
			parameters: (qtemp.parameters ?? []).map(parameterOf),
			responses: { 200: { description: 'Query results (SPARQL 1.1 JSON results format)', content: { 'application/json': { schema: queryResponseSchema(qtemp) } } }, ...errors([400, 401, 404, 429, 500]) }
		} };
	}

	// elementos del modelo (sólo lectura)
	for (const mel of conf.model ?? []) {
		const melData = dataset?.model?.[mel.id];
		schemas[mel.id] = elementSchema(melData);
		const ref = { $ref: `#/components/schemas/${mel.id}` };
		paths[`/resource/${mel.id}`] = { get: {
			operationId: `get_${mel.id}`, tags: ['resources'], summary: `Get a resource of ${mel.id}`, security,
			parameters: [{ name: 'iri', in: 'query', required: true, schema: { type: 'string' }, description: iriDescription(melData, 'IRI of the resource') }],
			responses: { 200: { description: 'The resource', content: { 'application/json': { schema: ref } } }, ...errors([400, 401, 404, 429, 500]) }
		} };
		paths[`/resources/${mel.id}`] = { get: {
			operationId: `list_${mel.id}`, tags: ['resources'], summary: `Get several resources of ${mel.id}`, security,
			parameters: [
				{ name: 'iris', in: 'query', required: true, style: 'form', explode: true,
					schema: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: maxIris },
					description: iriDescription(melData, `IRIs of the resources (max. ${maxIris}), which can be abbreviated with the prefix \`nspref\``) },
				{ name: 'ns', in: 'query', schema: { type: 'string' }, description: 'Namespace IRI that replaces the prefix `nspref:` in the IRIs' },
				{ name: 'nspref', in: 'query', schema: { type: 'string' }, description: 'Prefix used in the IRIs, e.g. `wcd` in `wcd:Pixel_2.5m_r1161c4204_tmax_c1991-2020`' }
			],
			responses: { 200: { description: 'The resources (only the IRI for a resource without data)', content: { 'application/json': { schema: { type: 'array', items: ref } } } }, ...errors([400, 401, 404, 429, 500]) }
		} };
	}

	return {
		openapi: '3.0.3',
		info: {
			title: `SCRAPI API ${conf.apiId}`,
			version: String(conf.versionCode ?? 1),
			description: conf.description ?? `Operations of the SCRAPI API "${conf.apiId}" (dataset "${conf.dataset ?? conf.apiId}"), generated from its configuration.`
		},
		// ruta absoluta de la API (con el prepath del proxy): la especificación se usa en
		// /apis/{apiId}/openapi.json y en /apis/{apiId}/docs/, y una relativa dependería de dónde se lee
		servers: [{ url: `${config.prepath ?? ''}/${config.apisPath ?? 'apis'}/${conf.apiId}` }],
		tags: [{ name: 'queries' }, { name: 'resources' }].filter(tag =>
			Object.values(paths).some(item => Object.values(item).some(op => op.tags?.includes(tag.name)))),
		paths,
		components: {
			schemas: {
				...schemas,
				Message: { type: 'object', properties: { status: { type: 'integer' }, message: { type: 'string' } } }
			},
			responses: {
				Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Message' } } } }
			},
			securitySchemes: {
				BearerAuth: { type: 'http', scheme: 'bearer', description: 'Read or write token of the API' },
				BasicAuth: { type: 'http', scheme: 'basic', description: 'SCRAPI user' }
			}
		}
	};
}

// rutas con el identificador en el camino -> rutas con ?id=
// /apis/a/query/q?x=1 -> /apis/a/query?id=q&x=1 (también resource/{el} y resources/{el})
const ALIAS = /^\/apis\/([A-Za-z0-9_-]{1,64})\/(query|resource|resources)\/([^/?]+)(\?.*)?$/;
function rewriteAliases(req, res, next) {
	const match = ALIAS.exec(req.url);
	if (match != null) {
		const [, apiId, kind, id, search] = match;
		const params = new URLSearchParams(search ?? '');
		params.delete('id');
		let decoded;
		try {
			decoded = decodeURIComponent(id);
		} catch {
			decoded = id;
		}
		const rest = params.toString();
		req.url = `/apis/${apiId}/${kind}?id=${encodeURIComponent(decoded)}${rest ? '&' + rest : ''}`;
		// el validador de OpenAPI busca la operación con originalUrl
		req.originalUrl = req.url;
	}
	next();
}

module.exports = { buildSpec, rewriteAliases };
