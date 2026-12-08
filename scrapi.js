#!/usr/bin/env node

// SCRAPI: Semantic Configurable Raster API

// librerías externas
const express = require('express');
const bodyParser = require('body-parser');
const responseTime = require('response-time');
const swaggerUi = require('swagger-ui-express');
const openApiValidator = require('express-openapi-validator');
const { v4: uuidv4 } = require('uuid');
const cors = require('cors');
const compression = require('compression');
const { rateLimit } = require('express-rate-limit');

// librerías propias
const config = require('./data/config');
const apiManager = require('./js/apiManager');
const logger = require('./js/logger');
const swaggerSpec = require('./js/swaggerSpec');
const apiOpenapi = require('./js/apiOpenapi'); // dic-26: especificación OpenAPI de cada API
const util = require('./js/util'); // para el hash


// inicializo app
const app = new express();
app.use(cors()); // habilito cors en todas las rutas
// dic-26: sólo me fío de X-Forwarded-For si viene del proxy inverso configurado (IP, lista o false)
app.set('trust proxy', config.trustProxy ?? false);
app.use(compression()); // dic-26: las respuestas JSON con muchos bindings comprimen muy bien


// inicializo rutas
const getRoutes = { };
const postRoutes = { };
const putRoutes = { };
const patchRoutes = { };        
const deleteRoutes = { };

function initServer() {
	// GET routes
	getRoutes['/users'] = apiManager.getUsers;
	getRoutes['/users/:login'] = apiManager.getUser;
	getRoutes['/users/:login/:actKey'] = apiManager.activateUser; // para activar a un usuario
	getRoutes['/apis'] = apiManager.getApis;
	getRoutes['/apis/:apiId'] = apiManager.getApi;
	getRoutes['/apis/:apiId/openapi.json'] = apiManager.getApiOpenapi; // dic-26
	getRoutes['/apis/:apiId/resource'] = apiManager.getResource;
	getRoutes['/apis/:apiId/resources'] = apiManager.getResources;
	getRoutes['/apis/:apiId/query'] = apiManager.answerQuery;

	// POST routes
	postRoutes['/users'] = apiManager.postUser; // para solicitar creación usuario
	postRoutes['/apis/:apiId/tokens'] = apiManager.regenerateTokens; // para regenerar los tokens de acceso
	postRoutes['/apis/:apiId/cleanCache'] = apiManager.cleanCacheApi;	
	
	// PUT routes
	putRoutes['/users/:login'] = apiManager.putUser;
	putRoutes['/apis/:apiId'] = apiManager.putApi;
	
	// DELETE routes
	deleteRoutes['/users/:login'] = apiManager.deleteUser;		
	deleteRoutes['/apis/:apiId'] = apiManager.deleteApi;
	
	// parse application/x-www-form-urlencoded
	app.use(bodyParser.urlencoded({ extended: true }));

	// parse application/json
	app.use(bodyParser.json({ limit: '50mb' })); // 2025/01/12 añadido el límite
	
	// dic-26: /apis/{apiId}/query/{queryId} y /resource(s)/{elementId} -> ?id= (las rutas de /apis/{apiId}/openapi.json)
	app.use(apiOpenapi.rewriteAliases);

	// 30-12-2020 documentación con swagger-jsdoc y swagger-ui-express (no hago logging de ésta)
	// dic-26: con serveFiles, que guarda la especificación en su propio swagger-ui-init.js; con
	// swaggerUi.serve el fichero es global y la documentación de cada API lo sobrescribiría
	const swaggerOptions = {  
		customSiteTitle: 'SCRAPI Service', 
		customCss: '.topbar { display: none }'
	};
	app.use(
		'/docs/',
		swaggerUi.serveFiles(swaggerSafe(swaggerSpec)),
		swaggerUi.setup(swaggerSafe(swaggerSpec), swaggerOptions)
	);
	// dic-26: documentación de cada API, como la de SCRAPI, con la especificación de GET /apis/{apiId}/openapi.json;
	// cuelga de la API (/apis/{apiId}/docs/), una ruta que no usa ninguna otra operación
	app.use('/apis/:apiId/docs', (req, res, next) => {
		const spec = apiManager.apiSpec(req.params.apiId);
		if (spec == null) {
			res.status(404).json({ status: 404, message: 'API not found: "' + req.params.apiId + '" is not registered' });
			return;
		}
		req.swaggerDoc = swaggerSafe(spec);
		next();
	}, swaggerUi.serveFiles(), swaggerUi.setup(null, {
		customSiteTitle: 'SCRAPI API',
		customCss: '.topbar { display: none }'
	}));
		
	// logging
	app.use(responseTime((req, res, time) => {
		// descarto las peticiones favicon.ico
		if (req.path === '/favicon.ico')
			return;
			
		// tipo de log según el código HTTP de la respuesta
		let loglev = "";
		if (res.statusCode >= 100) 
			loglev = "info";
		if (res.statusCode >= 400) 
			loglev = "warn";
		if (res.statusCode >= 500) 
			loglev = "error";
	
		// preparo mensaje de log
		const logmess = {};
		// info HTTP
		logmess.method = req.method;
		logmess.url = req.url;
		logmess.status = res.statusCode;
		// petición
		if (req.quuid != null)
			logmess.reqId = req.quuid;
		// usuario 
		if (req.login != null)
			logmess.user = req.login;
		// dic-26: hash corto del token, no el token
		if (req.token != null)
			logmess.token = util.shortHash(req.token);
		// IP del cliente (req.ip tiene en cuenta "trust proxy")
		if (req.ip != null)
			logmess.clientIP = req.ip.replace(/^::ffff:/, '');
		// mensaje de error
		if (res.errorMessage != null)
			logmess.error = res.errorMessage;
		// localización del recurso creado con peticiones POST
		if (res.loc != null)
			logmess.location = res.loc;
		// apiId
		if (req.params != null && req.params.apiId != null)
			logmess.apiId = req.params.apiId;
		// cacheado consultas, recursos cacheados y rasterReads
		if (res.cachedQuery != null)
			logmess.cachedQuery = res.cachedQuery;
		if (res.cachedResources != null)
			logmess.cachedResources = res.cachedResources;
		if (res.rasterReads != null)
			logmess.rasterReads = res.rasterReads;
		// tiempo para resolver la petición en milisegundos
		logmess.timeMilliseconds = Number(time.toFixed(2));
	
		// hago logging...
		logger.log({
			level: loglev,
			message: logmess
		});
		
		// 04-02-2021 analíticas previas
		// 07-10-2026 analíticas revisadas para GA4
		if (config.gaMeasurementId != null) {
			// preparo id de usuario anónimo
			// dic-26: HMAC con clave aleatoria que se renueva cada día (no se puede revertir a la IP)
			let ida;
			if (req.login != null)
				ida = util.anonId( req.login );
			else if (req.token != null)
				ida = util.anonId( req.token + logmess.clientIP );
			else
				ida = util.anonId( logmess.clientIP );
				
			// preparo datos evento
			const evdata = {};
			// apiId
			if (logmess.apiId != null)
				evdata.api_id = logmess.apiId;
			// detecto categoría de la llamada
			if (req.url === '/')
				evdata.cat = 'index';
			else if (req.url === '/users')
				evdata.cat = 'users';
			else if (req.url.includes('/users/') && req.url.split('/').length == 4)
				evdata.cat = 'actKey';
			else if (req.url.includes('/users/'))
				evdata.cat = 'user';
			else if (req.url === '/apis')
				evdata.cat = 'apis';
			else if (req.url.includes('/apis/') && req.url.includes('/tokens'))
				evdata.cat = 'apiTokens';
			else if (req.url.includes('/apis/') && req.url.includes('/resources'))
				evdata.cat = 'resources';
			else if (req.url.includes('/apis/') && req.url.includes('/resource'))
				evdata.cat = 'resource';
			else if (req.url.includes('/apis/') && req.url.includes('/query'))
				evdata.cat = 'query';
			else if (req.url.includes('/apis/') && req.url.split('/').length == 3)
				evdata.cat = 'api';
			else
				return;
			// extraigo id (para resources y queries)
			if (req.query.id != null)
				evdata.id = req.query.id;
			if (evdata.cat === 'resources' && req.query.iris != null)
				evdata.num_resources = req.query.iris.length;
			// método
			evdata.method = req.method;
			// resultado
			evdata.status_code = res.statusCode;
			// duración (ms)
			evdata.duration_ms = Number(time.toFixed(0));
			// cacheado consultas, recursos cacheados y rasterReads
			if (logmess.cachedQuery != null)
				evdata.cached = logmess.cachedQuery;
			if (evdata.cat === 'resource' && logmess.cachedResources != null)
				evdata.cached = logmess.cachedResources === 1;				
			if (evdata.cat === 'resources' && logmess.cachedResources != null && evdata.num_resources > 0)
				evdata.cache_hit_pct = Number((100 * logmess.cachedResources / evdata.num_resources).toFixed(1));
			if (logmess.rasterReads != null)
				evdata.raster_reads = logmess.rasterReads;
			
			// mando el evento con las analíticas
			sendAnalytics(ida, evdata);
		}
	}));
	

	// sirvo la página de índice aquí para que no me la corte el validador
	app.get('/', apiManager.getIndex);
	
	// 03-02-2021 sirvo los logs al root
	app.use('/logs', async function (req, res, next) {		
		// cojo login y password
		const [login, password] = basicCredentials(req);
		// valido el usuario (aunque sólo permito acceso al root)
		if (await apiManager.checkCredentials(login, password)) {
			// usuario válido, guardo el login en req
			req.login = login;
			// pero sólo permito acceso al root
			if (login === 'root') {
				next();
				return;
			}
			// acceso prohibido
			const err = new Error('Forbidden');
			err.status = 403;
			throw err;
		} 
		// sin autorización
		const err = new Error('Unauthorized');
		err.status = 401;
		throw err;
	});
	app.use('/logs', express.static('logs'));
	
	// dic-26: límite de peticiones por cliente, sólo si se configura en config.rateLimit
	// (desactivado por defecto: los topes de cada petición ya protegen el servicio, y un cliente
	// como Climatica no debería quedarse sin servicio por un usuario que pida muchas cosas)
	if (config.rateLimit != null) {
		app.use(rateLimit({
			windowMs: config.rateLimit.windowMs ?? 60 * 1000,
			limit: config.rateLimit.limit ?? 600,
			standardHeaders: 'draft-8',
			legacyHeaders: false,
			handler: (req, res) => {
				const objresp = { status: 429, message: 'Too Many Requests. Please slow down' };
				res.errorMessage = objresp.message;
				res.status(429).json(objresp);
			}
		}));
	}
	
	// 4-1-2021 openApiValidator para validar las peticiones
	swaggerSpec.servers = [ { 'url': '' } ]; // redefino para que funcione el validador
	app.use(
		openApiValidator.middleware({
			apiSpec: swaggerSpec,
			validateRequests: {
				// necesario para incluir parámetros en GET /apis/{apiId}/query
				allowUnknownQueryParameters: true
			},
			// dic-26: por defecto sólo fuera de producción (coste de CPU y riesgo de 500 por un desajuste del esquema)
			validateResponses: config.validateResponses ?? (process.env.NODE_ENV !== 'production'),
			
			// validación de seguridad con openApiValidator:
			// compruebo credenciales aquí e incluyo cabecera 'WWW-Authenticate' en tratamiento de errores		
			validateSecurity: {
				handlers: {
					// 30-01-2021 nueva validación => sólo credenciales válidas, no si tiene permiso
					BasicAuth: async (req, scopes, schema) => {													
						// cojo login y password
						const [login, password] = basicCredentials(req);
						// valido el usuario (cuenta activada y contraseña correcta)
						if (await apiManager.checkCredentials(login, password)) {
							// usuario válido, guardo el login en req
							req.login = login;
							return true;
						}						
						// si llega aquí, no hay coincidencia
						return false;
					},
					BearerAuth: async (req, scopes, schema) => {
						// cojo el token y lo guardo en req (se encargará el apiManager de validar el token)
						const token = (req.headers.authorization || '').split(' ')[1] || '';
						if (token != null) {
							req.token = token;
							return Promise.resolve(true);
						}
						return Promise.resolve(false); // no hay token ¿?
					}
				}
			}
		})
	);
	
	// genero uuid de petición para las llamadas a la API
	app.use(function (req, res, next) {
		req.quuid = uuidv4(); // UUID para trazar las consultas al log					
		next();
	});
	
	//  Add handlers for the app (from the routes).
	// GET routes
	for (let r in getRoutes) 
		app.get(r, getRoutes[r]);
	// POST routes        
	for (let r in postRoutes)
		app.post(r, postRoutes[r]);
	// PUT routes        
	for (let r in putRoutes)
		app.put(r, putRoutes[r]);
	// DELETE routes        
	for (let r in deleteRoutes)
		app.delete(r, deleteRoutes[r]);
			
	// 4-1-2021 error handler de openApiValidator 
	app.use((err, req, res, next) => {
		// preparo objeto de respuesta
		const objresp = {};			
		// pongo código de error
		objresp.status = err.status || 500; // error 500 si no viene incluido...
		// pongo mensaje
		objresp.message = err.name + ": " + err.message;
		// pongo mensaje de error en la respuesta
		res.errorMessage = objresp.message;
		
		// en caso de fallo de autenticación incluyo la cabecera 'WWW-Authenticate' para pedir credenciales desde el navegador
		if (objresp.status == 401)
			res.set('WWW-Authenticate', 'Basic realm="Access to SCRAPI"');
		
		// devuelvo la respuesta (no hago logging aquí, se hará al tratar la respuesta)
		res.status(objresp.status).json(objresp);		
	});
}

// dic-26: copia de una especificación para swagger-ui-express, que la mete en swagger-ui-init.js con
// String.replace: en la cadena de reemplazo "$`", "$'" y "$&" insertan trozos de la plantilla (un patrón
// terminado en "$" y seguido de "`" rompía el JavaScript). Con cada "$" doblado, el replace deja el texto original
function swaggerSafe(value) {
	if (typeof value === 'string')
		return value.split('$').join('$$');
	if (Array.isArray(value))
		return value.map(swaggerSafe);
	if (value != null && typeof value === 'object')
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [swaggerSafe(k), swaggerSafe(v)]));
	return value;
}

// login y password de la cabecera Authorization (Basic)
// dic-26: la contraseña puede contener ':' (antes se cortaba en el primero)
function basicCredentials(req) {
	const b64auth = (req.headers.authorization || '').split(' ')[1] || '';
	const cadena = Buffer.from(b64auth, 'base64').toString();
	const ind = cadena.indexOf(':');
	return ind < 0 ? [cadena, undefined] : [cadena.substring(0, ind), cadena.substring(ind + 1)];
}

function sendAnalytics(clientId, params) {
	// preparo un controlador para abortar la conexión si no responde en 1s
	const controller = new AbortController();
 	const timeout = setTimeout(() => {
		controller.abort();
	}, 1000);
	
	const url =	`${config.gaURLbase}?measurement_id=${config.gaMeasurementId}` +
		`&api_secret=${config.gaApiSecret}`;

	const body = {
		client_id: clientId,
		events: [{
			name: 'api_call',
			params
		}]
	};
	
	// mando los datos (se aborta si no responde en 1s)
	fetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(body),
		signal: controller.signal
	})
	.finally(() => {
		clearTimeout(timeout);
	})
	.catch(() => {
		// ignoramos errores
	});
}

function startServer() {    
    //  Start the app on the specific interface (and port).
	app.listen(config.port, function() {        	
		logger.info('SCRAPI server started on port ' + config.port);
    });
}

async function start() {
	// Inicializo usuarios y APIs
	await apiManager.init();
        
    // Configuro servidor y rutas
	initServer();
	
	// llamo a empezar el servidor
	startServer();
}


/**
 *  main():  Main code.
 *  dic-26: sólo arranca si se ejecuta directamente; las pruebas cargan el módulo y usan app
 */
if (require.main === module)
	start();

module.exports = { app, initServer };
