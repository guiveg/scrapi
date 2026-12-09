const fs = require('fs'); // para servir la página de índice
const crypto = require('crypto'); // para la caché de credenciales
const { LRUCache } = require('lru-cache');
const { v4: uuidv4 } = require('uuid');
const nodemailer = require("nodemailer");

const config = require('../data/config'); // para las URLs y locations
const logger = require('./logger'); // para el logging
const modelValidator = require('./modelValidator'); // para validar las configuraciones de las APIs
const dataManager = require('./dataManager'); // para los datos
const rasterManager = require('./rasterManager'); // para cerrar los rásteres abiertos al limpiar la caché
const util = require('./util'); // para ficheros
const apiOpenapi = require('./apiOpenapi'); // dic-26: especificación OpenAPI de cada API
const templateMigrator = require('./templateMigrator'); // dic-26: plantillas con la sintaxis de CRAFTS 3

const dirApiPath = './' + config.apisPath + '/';
const dirUsersPath = './' + config.dataPath + '/';
const usersFilePath = dirUsersPath + config.usersFile;

// objeto con todas las APIs (accesibles por clave)
var users = Object.create(null);

// objeto con todas las APIs (accesibles por clave)
const apis = Object.create(null);

/** 
 * @swagger 
 * tags: 
 *   - name: user 
 *     description: Operations with users
 *   - name: api 
 *     description: Operations with SCRAPI APIs
 *   - name: resource
 *     description: Resource operations with a SCRAPI API
 *   - name: query
 *     description: Query operations with a SCRAPI API
 * 
 * components:
 *   schemas:
 *     User:
 *       type: object
 *       additionalProperties: false
 *       properties:
 *         login:
 *           type: string
 *         password:
 *           type: string
 *           format: password
 *         firstName:
 *           type: string
 *         lastName:
 *           type: string
 *         email:
 *           type: string
 *           format: email
 *       required: [login, password, firstName, lastName, email]
 *  
 *     UserData:
 *       type: object
 *       additionalProperties: false
 *       properties:
 *         login:
 *           type: string
 *         firstName:
 *           type: string
 *         lastName:
 *           type: string
 *         email:
 *           type: string
 *           format: email
 *         created:
 *           type: string
 *           format: date-time
 *         activated:
 *           type: string
 *           format: date-time
 *         activationKey:
 *           type: string
 *         apis:
 *           type: object
 *           additionalProperties:
 *             type: object
 *             properties:
 *               created:
 *                 type: string
 *                 format: date-time
 *               modified:
 *                 type: string
 *                 format: date-time
 *               readToken:
 *                 type: string
 *               writeToken:
 *                 type: string
 *             required: [created, readToken, writeToken]
 *       required: [login, email, created, apis]
 * 
 *     ApiSummary:
 *       type: object
 *       additionalProperties: false
 *       properties:
 *         apiId:
 *           type: string
 *         url:
 *           type: string
 *           format: uri
 *       required: [apiId, url]
 * 
 *     Api:
 *       type: object
 *       additionalProperties: false
 *       properties:
 *         apiId:
 *           type: string
 *         dataset:
 *           type: string
 *           description: Dataset of the server the API is built on (worldclim, dasolidar). By default, the apiId
 *         versionCode:
 *           type: integer
 *         options:
 *           type: object
 *           additionalProperties: false
 *           properties:
 *             compactQueries:
 *               type: boolean
 *             singletonArrays:
 *               type: string
 *               enum: [collapse, keep]
 *             cache:
 *               type: object
 *               additionalProperties: false
 *               properties:
 *                 resourceTTL:
 *                   type: integer
 *                 resourceSliding:
 *                   type: boolean
 *                 queryTTL:
 *                   type: integer
 *                 querySliding:
 *                   type: boolean
 *         endpoints:
 *           type: array
 *           items:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               id:
 *                 type: string
 *               sparqlURI:
 *                 type: string
 *                 format: uri
 *               graphURI:
 *                 type: string
 *                 format: uri
 *               httpMethod:
 *                 type: string
 *                 enum: [GET, POST]
 *               maxConcurrentQueries:
 *                 type: integer
 *               resourcePage:
 *                 type: integer
 *               limit:
 *                 type: integer
 *               authInfo:
 *                 type: object
 *                 additionalProperties: false
 *                 properties:
 *                   user:
 *                     type: string
 *                   password:
 *                     type: string
 *                   type:
 *                     type: string
 *                     enum: [basic, digest]
 *                 required: [user, password, type]
 *               sparqlUpdate:
 *                 type: object
 *                 additionalProperties: false
 *                 properties:
 *                   sparqlURI:
 *                     type: string
 *                     format: uri
 *                   graphURI:
 *                     type: string
 *                     format: uri
 *                   httpMethod:
 *                     type: string
 *                     enum: [GET, POST]
 *                   authInfo:
 *                     type: object
 *                     additionalProperties: false
 *                     properties:
 *                       user:
 *                         type: string
 *                       password:
 *                         type: string
 *                       type:
 *                         type: string
 *                         enum: [basic, digest]
 *                     required: [user, password, type]
 *             required: [id, sparqlURI]
 *         model:
 *           type: array
 *           items:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               id:
 *                 type: string
 *               extends:
 *                 type: string
 *               types:
 *                 type: array
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   properties:
 *                     label:
 *                       type: string
 *                     endpoint:
 *                       type: string
 *                     inferred:
 *                       type: boolean
 *                     restrictions:
 *                       type: array
 *                       items:
 *                         type: string
 *                     altResult:
 *                       type: string
 *                     altVariable:
 *                       type: string
 *                     orderBy:
 *                       type: string
 *                     limit:
 *                       type: number
 *                     offset:
 *                       type: number
 *                     targetId:
 *                       type: string
 *                     embed:
 *                       type: boolean
 *                     writeonly:
 *                       type: boolean
 *                   required: [label, endpoint]
 *               props:
 *                 type: array
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   properties:
 *                     label:
 *                       type: string
 *                     endpoint:
 *                       type: string
 *                     proptype:
 *                       type: string
 *                       enum: [datatype, object]
 *                     propiri:
 *                       type: string
 *                       format: uri
 *                     propexpr:
 *                       type: string
 *                     targetId:
 *                       type: string
 *                     embed:
 *                       type: boolean
 *                     writeonly:
 *                       type: boolean
 *                     restrictions:
 *                       type: array
 *                       items:
 *                         type: string
 *                     altResult:
 *                       type: string
 *                     altVariable:
 *                       type: string
 *                     orderBy:
 *                       type: string
 *                     limit:
 *                       type: number
 *                     offset:
 *                       type: number
 *                   required: [label, endpoint, proptype]
 *                   oneOf:
 *                     - properties:
 *                         propiri:
 *                           type: string
 *                           format: uri
 *                       required:
 *                         - propiri
 *                     - properties:
 *                         propexpr:
 *                           type: string
 *                       required:
 *                         - propexpr
 *               joins:
 *                 type: array
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   properties:
 *                     label:
 *                       type: string
 *                     endpoint:
 *                       type: string
 *                     source:
 *                       type: string
 *                     inputRegex:
 *                       type: string
 *                     inputRegexGroup:
 *                       type: integer
 *                     inputTransform:
 *                       type: string
 *                     proptype:
 *                       type: string
 *                       enum: [datatype, object]
 *                     propiri:
 *                       type: string
 *                       format: uri
 *                     propexpr:
 *                       type: string
 *                     targetId:
 *                       type: string
 *                     embed:
 *                       type: boolean
 *                     nodistinct:
 *                       type: boolean
 *                     restrictions:
 *                       type: array
 *                       items:
 *                         type: string
 *                     altResult:
 *                       type: string
 *                     altVariable:
 *                       type: string
 *                     orderBy:
 *                       type: string
 *                     limit:
 *                       type: number
 *                   required: [label, endpoint, source, proptype]
 *                   oneOf:
 *                     - properties:
 *                         propiri:
 *                           type: string
 *                           format: uri
 *                       required:
 *                         - propiri
 *                     - properties:
 *                         propexpr:
 *                           type: string
 *                       required:
 *                         - propexpr
 *               notest:
 *                 type: boolean
 *             required: [id]
 *         queryTemplates:
 *           type: array
 *           items:
 *             type: object
 *             additionalProperties: false
 *             properties:
 *               id:
 *                 type: string
 *               endpoint:
 *                 type: string
 *               description:
 *                 type: string
 *               template:
 *                 type: string
 *               define:
 *                 type: string
 *               variables:
 *                 type: array
 *                 items:
 *                   type: string
 *               parameters:
 *                 type: array
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   properties:
 *                     label:
 *                       type: string
 *                     type:
 *                       type: string
 *                       enum: [iri, string, number, integer, boolean, 'iri[]', 'string[]', 'number[]', 'integer[]', 'boolean[]']
 *                     optional:
 *                       type: boolean
 *                   required: [label, type]
 *               notest:
 *                 type: boolean
 *             required: [id, endpoint, template, variables, parameters]
 *       required: [apiId, versionCode, endpoints, model, queryTemplates]
 *
 *     ApiResponse:
 *       type: object
 *       additionalProperties: false
 *       properties:
 *         status:
 *           type: integer
 *           format: int32
 *         message:
 *           type: string
 *         location:
 *           type: string
 *         url:
 *           type: string
 *           format: uri
 *       required: [status, message]
 * 
 *   securitySchemes:
 *     BasicAuth:
 *       type: http
 *       scheme: basic
 *     BearerAuth:
 *       type: http
 *       scheme: bearer
 */ 


// LECTURA DE USUARIOS DE FICHERO E INICIALIZACIÓN DE SUS APIs
async function init() {
	let existe = await util.checkFile(usersFilePath);
	if (existe) {
		logger.info('There is a users file', { event: 'users' });
		try {
			users = await util.loadFile(usersFilePath);
			logger.info('Users loaded', { event: 'users' });
			// dic-26: migro las contraseñas que estuvieran en claro a hashes scrypt
			let migradas = 0;
			for (const login in users) {
				if (users[login].password != null && !util.isPasswordHash(users[login].password)) {
					users[login].password = await util.hashPassword(users[login].password);
					migradas++;
				}
			}
			if (migradas > 0) {
				await util.saveFile(usersFilePath, users);
				logger.info(`Passwords of ${migradas} users migrated to scrypt hashes`, { event: 'users' });
			}
			// una vez cargado el fichero de usuarios, inicializo las APIS
			for (let login in users) {
				const user = users[login];				
				for (let apiId in user.apis) {
					// si falla la inicialización de una API hacemos logging del error y vamos con la siguiente
					try {
						const path = dirApiPath + apiId + ".json";
						let confExiste = await util.checkFile(path);
						if (confExiste) {
							// cargo api del fichero
							let apiConfig = await util.loadFile(path);
							// dic-26: plantillas de consultas a la sintaxis de CRAFTS 3; si cambian, se guarda
							// la configuración migrada y la anterior queda en <apiId>.json.bak
							const migration = templateMigrator.migrateApiConfig(apiConfig);
							if (migration.changed) {
								await util.saveFile(path + '.bak', apiConfig);
								await util.saveFile(path, migration.config);
								apiConfig = migration.config;
								logger.info(`The query templates of the API "${apiId}" have been migrated (previous configuration in ${apiId}.json.bak)`, { event: 'api' });
								for (const note of migration.notes)
									logger.warn(`API "${apiId}": ${note}`, { event: 'api' });
							}
							// analizo si la api cargada es correcta
							if (apiConfig.apiId != null && apiConfig.apiId === apiId) {			
								// 2021-07-11 dejo de validar el modelo al iniciar, se supone que se hizo bien en su momento
								// etiqueta correcta... pido validación del modelo
								//await modelValidator.validateAPIConfig(apiConfig, {quuid: 'init', apiId: apiId});
								// configuración validada => creo la API y guardo
								apis[apiId] = createAPI(apiConfig);
								// ha ido bien
								logger.info('The initialization of the API "' +apiId + '" has succeeded', { event: 'api' });							
							} else throw new Error("The configuration has a wrong apiId");
						} else throw new Error('No configuration file');	
					} catch(err) {	// no pudo configurarse la API... hacemos logging del error
						logger.error('The initialization of the API "' +apiId + '" has failed: ' + err.message, { event: 'api' });
					}				
				} // for user apis
			} // for users
			logger.info('The initialization of the APIs has finished', { event: 'api' });
			return;
		} catch(err) {
			logger.error('Error loading the users file: ' + err.message, { event: 'users' });
			// error no salvable...
			throw err;
		}
	} else {
		logger.warn('There is NO users file', { event: 'users' });
		try {
			// creo usuario root
			users.root = {
				login: 'root',
				password: await util.hashPassword(config.root),
				email: config.rootEmail,
				created: new Date().toISOString(),
				apis: {}
			};			
			// guardo fichero usuarios
			await util.saveFile(usersFilePath, users);
			return;
		} catch(err) {
			logger.error('Error creating the users file: ' + err.message, { event: 'users' });
			// error no salvable...
			throw err;
		}
	}
}

function createAPI(config) {
	// copia profunda de la configuración
	const apiConfig = structuredClone(config);
 	// inicializo la api con la configuración (inmutable)
	const api = {
		config: Object.freeze(apiConfig)
	};	
	// inicializo modelById
	api.modelById = Object.create(null);
	for (const el of api.config.model)
		api.modelById[el.id] = el;
	// inicializo qtempsById
	api.qtempsById = Object.create(null);
	for (const qt of api.config.queryTemplates)
		api.qtempsById[qt.id] = qt;
	// inicializo endpointsById
	api.endpointsById = Object.create(null);
	for (const ep of api.config.endpoints) {
		api.endpointsById[ep.id] = ep;
		// oct-26: si hay sparqlUpdate, incluyo endpoint de actualización normalizado
		if (ep.sparqlUpdate) {
			const epu = {
				...ep.sparqlUpdate,
				id: ep.id + "_update"
			}
			// replico info del endpoint contenedor si no estuviera incluida
			epu.sparqlURI ??= ep.sparqlURI;
			epu.graphURI ??= ep.graphURI;
			epu.httpMethod ??= ep.httpMethod;
			epu.authInfo ??= ep.authInfo;
			// guardo
			api.endpointsById[epu.id] = epu;
		}
	}
	return api;
}


// SERVE INDEX FILE
async function getIndex(req, res, next) {	
	// sirvo el fichero index.html
	const indexpath = './index.html';
	res.type('html');
	fs.createReadStream(indexpath).pipe(res);
	return;
}


// CÓDIGO HTTP DE UN ERROR
// dic-26: los procesadores marcan los errores del cliente con err.code (400, 429...)
function errorStatus(err) {
	return Number.isInteger(err?.code) && err.code >= 400 && err.code < 500 ? err.code : 500;
}


// FUNCIONES DE USUARIOS
function retrieveUser(login) {
	return users[login];
}
// dic-26: comprobación de credenciales (cuenta activada y contraseña correcta)
// scrypt tarda unos 40 ms por diseño, así que guardo en memoria las credenciales ya verificadas
// la clave es un HMAC (con clave aleatoria en memoria) de login, contraseña y hash guardado:
// si cambia la contraseña cambia el hash y la entrada anterior deja de servir
// los intentos fallidos no se guardan, así que probar contraseñas sigue costando lo mismo
const credentialsKey = crypto.randomBytes(32);
const verifiedCredentials = new LRUCache({ max: 1000, ttl: 15 * 60 * 1000 });
async function checkCredentials(login, password) {
	const user = typeof login === 'string' && Object.hasOwn(users, login)? users[login] : null;
	if (user == null || user.activationKey != null || typeof password !== 'string')
		return false;
	const key = crypto.createHmac('sha256', credentialsKey)
		.update(`${login}\0${password}\0${user.password}`).digest('base64');
	if (verifiedCredentials.has(key))
		return true;
	const valida = await util.verifyPassword(password, user.password);
	if (valida)
		verifiedCredentials.set(key, true);
	return valida;
}
// dic-26: datos de un usuario para las respuestas (sin el hash de la contraseña)
function userData(user) {
	const { password, ...data } = user;
	return data;
}
function retrieveApiOwner(apiId) {
	for (let login in users) {
		const user = users[login];
		for (let evapid in user.apis) {
			if (evapid === apiId)
				return login;
		}
	}
	return null; // si no hay coincidencia
}
function validarTokenApi(token, apiId, escritura) {
	// obtengo owner de la api
	const owner = retrieveApiOwner(apiId);
	if (owner != null) {
		// comparo primero con el token de escritura (válido también para lectura)
		if (token === users[owner].apis[apiId].writeToken)
			return true;
		if (!escritura && token === users[owner].apis[apiId].readToken)
			return true;	
	}
	return false;
}


/** 
  * @swagger 
  * /users: 
  *   get: 
  *     summary: Get the list of SCRAPI users (requires root access)
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - user
  *     operationId: getUsers
  *     responses: 
  *       '200': 
  *         description: The list of users
  *         content:
  *           application/json:
  *             schema:
  *               type: object
  *               additionalProperties:
  *                 $ref: '#/components/schemas/UserData'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function getUsers(req, res, next) {
	// sólo acceso root
	if (req.login !== 'root') {
		const objresp = {};
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;	
	}

	// devuelvo los usuarios (sin contraseñas)
	res.type('json');
	res.send( Object.fromEntries(Object.entries(users).map(([login, user]) => [login, userData(user)])) );
	return;
}

/** 
  * @swagger 
  * /users: 
  *   post: 
  *     summary: Create a SCRAPI user
  *     tags: 
  *       - user
  *     operationId: postUser
  *     requestBody:
  *       description: User info to create the user
  *       required: true
  *       content:
  *         application/json:
  *           schema: 
  *             $ref: '#/components/schemas/User'
  *     responses:
  *       '201': 
  *         description: User created
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '400': 
  *         description: Invalid user
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function postUser(req, res, next) {
	// extraigo la info de usuario (ya validado por openApiValidator)
	const userInfo = req.body;
		
	// pregenero objeto de respuesta
	const objresp = {};	
	
	// compruebo si ya existe el login 
	if (users[userInfo.login] != null) {
		objresp.status = 400;
		objresp.message = 'Login already exists';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
		
	// validación de longitud de login y password
	try {
		if (userInfo.login.length < 4)
			throw new Error("Login too short (min. 4 characters)");
		if (userInfo.login.length > 12)
			throw new Error("Login too long (max. 12 characters)");
		if (userInfo.password.length < 6)
			throw new Error("Password too short (min. 6 characters)");	
	} catch(err) {
		objresp.status = 400;
		objresp.message = err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;	
	}
	
	// completo datos de usuario
	// dic-26: guardo el hash de la contraseña, nunca la contraseña
	userInfo.password = await util.hashPassword(userInfo.password);
	userInfo.created = new Date().toISOString();
	userInfo.apis = {};
	userInfo.activationKey = uuidv4(); // pendiente activación por email
				
	// preparo la ruta y url para incluir en objresp
	const loc = config.prepath + '/' + config.userPath + '/' + userInfo.login;
	const url = config.scheme + '://' + config.authority + loc;	
	
	// mando correo de activación
	const link = url + '/' + userInfo.activationKey;
	const transporter = nodemailer.createTransport(config.smtpServer);
	const message = {
		from: '"SCRAPI" <' + config.smtpServer.auth.user + '>', // sender address
    	to: userInfo.email, // list of receivers
    	subject: "Activate your SCRAPI account", // Subject line
		//text: "Hello world?", // plain text body
		html: 'Welcome to this SCRAPI service. In order to activate your account, please click on <a href="' + link + '">this link</a>' // html body
	};
	try {
		await transporter.sendMail(message);
	} catch(err) {
		objresp.status = 500;
		objresp.message = 'User creation error: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
			
	// guardo usuario
	users[userInfo.login] = userInfo;
	// guardo fichero de usuarios
	try {
		await util.saveFile(usersFilePath, users);
	} catch(err) {
		objresp.status = 500;
		objresp.message = 'User creation error: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// respuesta
	objresp.status = 201;
	objresp.message = 'User created. We have sent you an email with the activation instructions';

	objresp.location = loc;
	objresp.url = url;
	
	// ajusto también localización en la respuesta
	res.location(loc);
	res.loc = loc;
	
	// logging usuario creado
	logger.info('User "' + userInfo.login + '" has been created', { event: 'users' });
	
	// devuelvo respuesta
	res.type('json');
	res.status(objresp.status).send(objresp);
	return;
}

/** 
  * @swagger 
  * /users/{login}/{actKey}: 
  *   get: 
  *     summary: Activate a SCRAPI user
  *     tags: 
  *       - user
  *     operationId: activateUser
  *     parameters:
  *       - name: login
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *       - name: actKey
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     responses:
  *       '200': 
  *         description: User activated
  *         content:
  *           application/json:  
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '400': 
  *         description: Invalid request
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: User not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function activateUser(req, res, next) {
	// extraigo login y actKey
	const login = req.params.login;
	const actKey = req.params.actKey;
	
	// inicializo objeto respuesta
	const objresp = {};
	
	// compruebo si existe el usuario
	if (users[login] == null) {
		// no existe...
		objresp.status = 404;
		objresp.message = 'User not found';
		res.errorMessage = objresp.message;
	} // compruebo si el usuario requiere activación
	else if (users[login].activationKey == null) {
		// ya activado...
		objresp.status = 400;
		objresp.message = 'Invalid request. User already activated';
		res.errorMessage = objresp.message;
	} // compruebo si la clave de activación está bien
	else if (users[login].activationKey !== actKey) {
		// clave no coincide...
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
	} else {
		// activación correcta
		delete users[login].activationKey;
		users[login].activated = new Date().toISOString();
		// guardo fichero de usuarios
		try {
			await util.saveFile(usersFilePath, users);
			// respuesta
			objresp.status = 200;
			objresp.message = 'User activated';
			// logging usuario activado
			logger.info('User "' + login + '" has been activated', { event: 'users' });
		} catch(err) {
			objresp.status = 500;
			objresp.message = 'User activation error: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
		}
	}
	
	// devuelvo respuesta
	res.type('json');
	res.status(objresp.status).send(objresp);
	return;
}


/** 
  * @swagger 
  * /users/{login}: 
  *   get: 
  *     summary: Get a SCRAPI user
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - user
  *     operationId: getUser
  *     parameters:
  *       - name: login
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     responses:
  *       '200': 
  *         description: The user
  *         content:
  *           application/json:  
  *             schema: 
  *               $ref: '#/components/schemas/UserData'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: User not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function getUser(req, res, next) {
	// extraigo login
	const login = req.params.login;
	// inicializo objeto de respuesta
	const objresp = {};
	res.type('json');
	// compruebo si tiene permiso
	if (req.login !== 'root' && req.login !== login) {
		// sin permiso...
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
	} else if (users[login] == null) { // compruebo si existe el usuario
		// no existe...
		objresp.status = 404;
		objresp.message = 'User not found';
		res.errorMessage = objresp.message;
	} else { // existe, devuelvo los datos del usuario (sin contraseña)
		res.status(200).send(userData(users[login]));
		return;
	}	
	res.status(objresp.status).send(objresp);
	return;
}


/** 
  * @swagger 
  * /users/{login}: 
  *   put: 
  *     summary: Update a SCRAPI user
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - user
  *     operationId: putUser
  *     parameters:
  *       - name: login
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     requestBody:
  *       description: User info to update the user
  *       required: true
  *       content:
  *         application/json:
  *           schema: 
  *             $ref: '#/components/schemas/User'
  *     responses:
  *       '200': 
  *         description: User updated
  *         content:
  *           application/json:  
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '400': 
  *         description: Bad request
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: User not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function putUser(req, res, next) {	
	// extraigo login
	const login = req.params.login;
	// extraigo la info de usuario (ya validado por openApiValidator)
	const userInfo = req.body;
		
	// pregenero objeto de respuesta
	const objresp = {};
	
	// compruebo si tiene permiso
	if (req.login !== 'root' && req.login !== login) {
		// sin permiso...
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}

	// compruebo que ya exista el login 
	if (users[login] == null) {
		objresp.status = 404;
		objresp.message = 'User not found';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// compruebo que coincida el login 
	if (userInfo.login !== login) {
		objresp.status = 400;
		objresp.message = 'Bad request. The login in the path is not the same as the one in the body request';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// validación de longitud de password
	if (userInfo.password.length < 6) {
		objresp.status = 400;
		objresp.message = "Password too short (min. 6 characters)"
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;	
	}
	
	// petición correcta, actualizo datos (dic-26: con el hash de la contraseña)
	users[login].password = await util.hashPassword(userInfo.password);
	users[login].firstName = userInfo.firstName;
	users[login].lastName = userInfo.lastName;
	users[login].email = userInfo.email;

	// guardo fichero de usuarios
	try {
		await util.saveFile(usersFilePath, users);
	} catch(err) {
		objresp.status = 500;
		objresp.message = 'User update error: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);		
		return;
	}

	// logging usuario actualizado
	logger.info('User "' + login + '" has been updated', { event: 'users' });
	
	// respuesta
	objresp.status = 200;
	objresp.message = 'User updated';	
	// devuelvo respuesta
	res.type('json');
	res.status(objresp.status).send(objresp);
	return;
}


/** 
  * @swagger 
  * /users/{login}: 
  *   delete: 
  *     summary: Delete a SCRAPI user
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - user
  *     operationId: deleteUser
  *     parameters:
  *       - name: login
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     responses:
  *       '200': 
  *         description: User deleted
  *         content:
  *           application/json:  
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: User not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function deleteUser(req, res, next) {
	// extraigo login
	const login = req.params.login;
		
	// pregenero objeto de respuesta
	const objresp = {};
	
	// compruebo si tiene permiso
	if (login === 'root' || (req.login !== 'root' && req.login !== login) ) {
		// sin permiso...
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}

	// compruebo que ya exista el login 
	if (users[login] == null) {
		objresp.status = 404;
		objresp.message = 'User not found';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// petición válida
	try {
		// borro primero las APIs
		for (let apiId in users[login].apis) {
			// elimino toda la información de la API
			delete apis[apiId];			
			// elimino fichero con la configuración
			const path = dirApiPath + apiId + ".json";
			await util.deleteFile(path);						
			// dic-26: limpio su caché (antes se llamaba al dumpManager de CRAFTS, que ya no existe)
			dataManager.cleanAPICache(apiId);
			// mensaje para el log...
			logger.info('API "' + apiId + '" has been deleted', { event: 'api' });
		} 
	
		// borro el usuario
		delete users[login];
		// guardo fichero de usuarios
		await util.saveFile(usersFilePath, users);
	} catch(err) {
		objresp.status = 500;
		objresp.message = 'User deletion error: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;	
	}

	// logging usuario borrado
	logger.info('User "' + login + '" has been deleted', { event: 'users' });
		
	// respuesta
	objresp.status = 200;
	objresp.message = 'User deleted';	
	// devuelvo respuesta
	res.type('json');
	res.status(objresp.status).send(objresp);
	return;
}



// FUNCIONES PARA DEVOLVER EL LISTADO DE APIS Y CADA API (su configuración)

/** 
  * @swagger 
  * /apis: 
  *   get: 
  *     summary: Get the list of the configured APIs
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - api
  *     operationId: listApis
  *     responses: 
  *       '200': 
  *         description: A list of API summaries
  *         content:
  *           application/json:
  *             schema: 
  *               type: array
  *               items:
  *                 $ref: '#/components/schemas/ApiSummary'
  *               example:
  *                 - apiId: worldclim
  *                   url: https://scrapi.gsic.uva.es/v2/apis/worldclim
  *                 - apiId: dasolidar
  *                   url: https://scrapi.gsic.uva.es/v2/apis/dasolidar
  *         links:
  *           GetApiByID:
  *             operationId: getApi
  *             parameters:
  *               apiId: '$response.body#/apiId'
  *             description: >
  *               The `apiId` value of an ApiSummary returned in the response can be used as
  *               the `apiId` parameter in `GET /apis/{apiId}`
  */ 
function getApis(req, res, next) {
	// devuelvo las apis registradas
	const salida = [];	
	for (let apiId in apis) {
		// para cada api registrada...
		const apires = {
			"apiId": apiId,
			"url": config.scheme + '://' + config.authority
				+ config.prepath + '/' + config.apisPath + '/' + apiId
		};
		salida.push(apires)
	}
	
	// devuelvo la lista
	res.type('json');
	res.send( salida );
	return;
}

/** 
  * @swagger 
  * /apis/{apiId}: 
  *   get: 
  *     summary: Get a configured API
  *     security:
  *       - BasicAuth: []
  *       - BearerAuth: []
  *     tags: 
  *       - api
  *     operationId: getApi
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string 
  *     responses:
  *       '200': 
  *         description: A configuration of an API
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/Api'
  *       '401': 
  *         description: Unauthorized
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function getApi(req, res, next) {	
	// extraigo apiId
	const apiId = req.params.apiId;
	
	// si hay token hay que mirar si es válido
	if (req.token != null) {
		const valido = validarTokenApi(req.token, apiId, false);
		if (!valido) {
			// sin autorización
			const objresp = {};
			objresp.status = 401;
			objresp.message = 'Unauthorized. Your token is not valid';
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
	}
	
	// compruebo si existe la api
	if (apis[apiId] == null) {
		// no existe...
		const objresp = {};
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// todo ok, devuelvo la configuración
	res.type('json');
	// sólo muestro info acceso endpoints si es el dueño de la API o root
	if (req.token != null || (req.login !== 'root' && retrieveApiOwner(apiId) !== req.login) ) {
		// hay que borrar authinfo en la respuesta...
		const config = {
			...apis[apiId].config,
			endpoints: apis[apiId].config.endpoints.map(endpoint => {
				const { authInfo, ...ep } = endpoint;
				if (ep.sparqlUpdate) {
					const { authInfo, ...sparqlUpdate } = ep.sparqlUpdate;
					ep.sparqlUpdate = sparqlUpdate;
				}
			return ep;
			})
		};
		// mando la api
		res.send(config);
	}
	else // devuelvo la API completa
		res.send( apis[apiId].config );
	return;
}


// dic-26: ESPECIFICACIÓN OPENAPI DE UNA API (como en CRAFTS 3)
/**
  * @swagger
  * /apis/{apiId}/openapi.json:
  *   get:
  *     summary: Get the OpenAPI specification of an API
  *     description: |
  *       Specification generated from the configuration of the API and its dataset: each query
  *       template is an operation with its parameters, and each model element has its read
  *       operations, with a schema of its resources. The operations use the paths
  *       `/apis/{apiId}/query/{queryId}`, `/apis/{apiId}/resource/{elementId}` and
  *       `/apis/{apiId}/resources/{elementId}`, equivalent to the ones with the `id` query parameter.
  *       The specification can be opened with any OpenAPI tool or used to generate clients;
  *       `/apis/{apiId}/docs/` shows it with Swagger UI, like this page for SCRAPI
  *     security:
  *       - BasicAuth: []
  *       - BearerAuth: []
  *     tags:
  *       - api
  *     operationId: getApiOpenapi
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     responses:
  *       '200':
  *         description: OpenAPI 3 specification of the API
  *         content:
  *           application/json:
  *             schema:
  *               type: object
  *       '401':
  *         description: Unauthorized
  *         content:
  *           application/json:
  *             schema:
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404':
  *         description: API not found
  *         content:
  *           application/json:
  *             schema:
  *               $ref: '#/components/schemas/ApiResponse'
  * /apis/{apiId}/docs/:
  *   get:
  *     summary: Interactive documentation of an API (Swagger UI)
  *     description: |
  *       Swagger UI page of the specification of `/apis/{apiId}/openapi.json`, where every query
  *       template and model element of the API can be tried. Open it in a browser (the trailing slash is needed)
  *     tags:
  *       - api
  *     operationId: getApiDocs
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     responses:
  *       '200':
  *         description: HTML page
  *         content:
  *           text/html:
  *             schema:
  *               type: string
  *       '404':
  *         description: API not found
  *         content:
  *           application/json:
  *             schema:
  *               $ref: '#/components/schemas/ApiResponse'
  */
function getApiOpenapi(req, res, next) {
	const apiId = req.params.apiId;
	// si hay token hay que mirar si es válido para lectura
	if (req.token != null && !validarTokenApi(req.token, apiId, false)) {
		const objresp = { status: 401, message: 'Unauthorized. Your token is not valid' };
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	const spec = apiSpec(apiId);
	if (spec == null) {
		const objresp = { status: 404, message: 'API not found: "' + apiId + '" is not registered' };
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	res.json(spec);
}
// especificación OpenAPI de una API registrada (null si no existe); también para /apis/{apiId}/docs/
function apiSpec(apiId) {
	if (typeof apiId !== 'string' || !Object.hasOwn(apis, apiId))
		return null;
	const api = apis[apiId];
	return apiOpenapi.buildSpec(api, dataManager.datasetConfig(dataManager.datasetOf(api)));
}


// FUNCIÓN PARA CREAR O ACTUALIZAR UNA API
/**
  * @swagger 
  * /apis/{apiId}: 
  *   put: 
  *     summary: Update or create a configured API (requires root access)
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - api
  *     operationId: putApi
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     requestBody:
  *       description: The API configuration to create or update
  *       required: true
  *       content:
  *         application/json:
  *           schema: 
  *             $ref: '#/components/schemas/Api'
  *     responses:
  *       '200': 
  *         description: API updated
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '201': 
  *         description: API created
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '400': 
  *         description: Invalid API configuration
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function putApi(req, res, next) {
	// extraigo apiId
	const apiId = req.params.apiId;
	// extraigo la configuración (modelo validado a nivel grueso por openApiValidator)
	// dic-26: con las plantillas de consultas pasadas a la sintaxis de CRAFTS 3 (se admiten las anteriores)
	const migration = templateMigrator.migrateApiConfig(req.body);
	const apiconf = migration.config;
	for (const note of migration.notes)
		logger.info(`PUT API "${req.params.apiId}": ${note}`, { event: 'api' });
		
	// pregenero objeto de respuesta
	const objresp = {};
	
	// obtengo owner de la API (si no existe lo asigno a req.login)
	const owner = retrieveApiOwner(apiId) ?? req.login;
	
	// dic-26: sólo root crea o modifica APIs (cada API va ligada a un conjunto de datos del servidor)
	if (req.login !== 'root') {
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;		
	}	
	
	// compruebo si apiId es correcto
	if (apiconf.apiId == null || apiconf.apiId !== apiId) {
		objresp.status = 400;
		objresp.message = 'Invalid API configuration: the configuration has a wrong apiId';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// creamos la api a partir de la configuración y la validamos frente a su conjunto de datos
	// dic-26: sin api de test (ya no hay endpoints que probar)
	const api = createAPI(apiconf);
	try {
		modelValidator.validateApi(api, dataManager.datasetConfig(dataManager.datasetOf(api)));
	} catch(err) {
		objresp.status = 400;
		objresp.message = 'Invalid API configuration: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		//console.error(err.stack);
		return;		
	}
	
	// ha ido bien, borramos la caché si existía una api previa
	if (apis[apiId] != null)
		dataManager.cleanAPICache(apiId);
	
	// guardamos la configuración en un fichero
	try {
		const path = dirApiPath + apiId + ".json";
		await util.saveFile(path, apiconf);		
	} catch(err) {
		// error en el guardado
		objresp.status = 500;
		objresp.message = 'API creation error: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// si es una api nueva...
	if (apis[apiId] == null) {
		objresp.status = 201;
		objresp.message = 'API "' + apiId + '" has been created';		
		// guardo referencia a la api con su dueño y genero tokens de acceso
		users[owner].apis[apiId] = {
			created: new Date().toISOString(),
			readToken: uuidv4(), 
			writeToken:	uuidv4()
		};
	}
	else {	// es una actualización
		objresp.status = 200;
		objresp.message = 'API "' + apiId + '" has been updated';
		// añado campo de modified
		users[owner].apis[apiId].modified = new Date().toISOString();
	}
	
	// hay que guardar el fichero de usuarios
	try {
		// guardo el fichero de usuarios
		await util.saveFile(usersFilePath, users);
	} catch(err) {
		// error en el guardado de la lista
		objresp.status = 500;
		objresp.message = 'API creation error: ' + err.message;
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// configuración validada => guardo la API (y piso lo que había si es una actualización)
	apis[apiId] = api;
	logger.info(objresp.message, { event: 'api' });
		
	// preparo la ruta y url para incluir en objresp
	const loc = config.prepath + '/' + config.apisPath + '/' + apiId;
	const url = config.scheme + '://' + config.authority + loc;
	objresp.location = loc;
	objresp.url = url;
	
	// ajusto también localización en la respuesta
	res.location(loc); 
	res.loc = loc;
	
	// devuelvo respuesta
	res.type('json');
	res.status(objresp.status).send(objresp);
	return;
}


/** 
  * @swagger 
  * /apis/{apiId}/tokens: 
  *   post: 
  *     summary: Regenerate the access tokens of a SCRAPI API
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - api
  *     operationId: regenerateTokens
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *     responses:
  *       '200': 
  *         description: API tokens regenerated
  *         content:
  *           application/json:  
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function regenerateTokens(req, res, next) {
	// extraigo apiId
	const apiId = req.params.apiId;
	
	// pregenero objeto de respuesta
	const objresp = {};
	
	// compruebo si tiene permiso
	const owner = retrieveApiOwner(apiId);
	if (req.login !== 'root' && owner != null && owner !== req.login) {
		// ni es root, ni la API está por definir, ni es el dueño de la API
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
	} else if (apis[apiId] == null) { // // compruebo si existe la api
		// no existe...
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
	} else { // existe la API
		// actualizo tokens
		users[owner].apis[apiId].readToken = uuidv4();
		users[owner].apis[apiId].writeToken = uuidv4();	
		try {
			// guardo fichero de usuarios
			await util.saveFile(usersFilePath, users);
			// logging tokens regenerados
			logger.info('Access tokens of API "' + apiId + '" has been regenerated', { event: 'api' });	
			// respuesta OK
			objresp.status = 200;
			objresp.message = 'API tokens regenerated';	
		} catch(err) {
			objresp.status = 500;
			objresp.message = 'Regenerate API tokens error: ' + err.message;
			res.errorMessage = objresp.message;	
		}
	}	
	// devuelvo respuesta (común a todos los casos)
	res.type('json');
	res.status(objresp.status).send(objresp);
	return;
}


/** 
  * @swagger 
  * /apis/{apiId}/cleanCache: 
  *   post: 
  *     summary: Clean the cache of a configured API (and close the open raster files, e.g. after replacing them on disk)
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - api
  *     operationId: cleanCacheApi
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string  
  *     responses:
  *       '200': 
  *         description: Cache of the API cleaned
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function cleanCacheApi(req, res, next) {
	// extraigo apiId
	const apiId = req.params.apiId;
	
	// inicializo objeto de respuesta
	const objresp = {};
	
	// compruebo si tiene permiso
	const owner = retrieveApiOwner(apiId);
	if (req.login !== 'root' && owner != null && owner !== req.login) {
		// ni es root, ni la API está por definir, ni es el dueño de la API
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;		
	}
	
	// compruebo si existe la api
	if (apis[apiId] == null) {
		// no existe...
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
	}
	else {
		// existe, solicito al dataManager
		// dic-26: cierro también los rásteres abiertos, por si se han sustituido ficheros en disco
		try {
			dataManager.cleanAPICache(apiId);
			rasterManager.clearDatasetPool();
		} catch(err) {
			objresp.status = 500;
			objresp.message = 'Clean cache error: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			//console.error(err.stack);
			return;
		}
			
		// la limpieza de la caché ha ido bien, devuelvo resultado
		objresp.status = 200;
		objresp.message = 'The cache of API "' + apiId + '" has been cleaned';
		// mensaje para el log...
		logger.info(objresp.message, { event: 'api' });
			
		res.type('json');
		res.send( objresp );
	}
	return;
}


/** 
  * @swagger 
  * /apis/{apiId}: 
  *   delete: 
  *     summary: Delete a configured API
  *     security:
  *       - BasicAuth: []
  *     tags: 
  *       - api
  *     operationId: deleteApi
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string  
  *     responses:
  *       '200': 
  *         description: API deleted
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '403': 
  *         description: Forbidden
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */ 
async function deleteApi(req, res, next) {
	// extraigo apiId
	const apiId = req.params.apiId;
	
	// inicializo objeto de respuesta
	const objresp = {};
	
	// compruebo si tiene permiso
	const owner = retrieveApiOwner(apiId);
	if (req.login !== 'root' && owner != null && owner !== req.login) {
		// ni es root, ni la API está por definir, ni es el dueño de la API
		objresp.status = 403;
		objresp.message = 'Forbidden';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;		
	}
	
	// compruebo si existe la api
	if (apis[apiId] == null) {
		// no existe...
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
	} else { // existe, borro la API
		try {
			// elimino toda la información de la API
			delete apis[apiId];
					
			// borro los limiters de la API
	
			// elimino fichero con la configuración
			const path = dirApiPath + apiId + ".json";
			await util.deleteFile(path);		
			
			// borro API de los usuarios y actualizo fichero usuarios			
			if (owner != null) {
				delete users[owner].apis[apiId];
				await util.saveFile(usersFilePath, users);
			}
			
			// el borrado ha ido bien, devuelvo resultado
			objresp.status = 200;
			objresp.message = 'API "' + apiId + '" has been deleted';
			// mensaje para el log...
			logger.info(objresp.message, { event: 'api' });
			
			res.type('json');
			res.send( objresp );
		} catch(err) {
			objresp.status = 500;
			objresp.message = 'API deletion error: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);		
		}
	}
	return;
}



// FUNCIONES PARA DEVOLVER REPRESENTACIONES DE LOS RECURSOS SOLICITADOS
/** 
  * @swagger 
  * /apis/{apiId}/resource: 
  *   get: 
  *     summary: Get the data about a resource from a configured API
  *     security:
  *       - BasicAuth: []
  *       - BearerAuth: []
  *     tags: 
  *       - resource
  *     operationId: getResource
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *         description: The id of the API
  *       - name: id
  *         in: query
  *         required: true
  *         schema:
  *           type: string
  *         description: The id of a model element defined in the API
  *       - name: iri
  *         in: query
  *         required: true
  *         schema:
  *           type: string
  *           format: uri
  *         allowReserved: true # para que no se queje el validador
  *         description: The IRI of the resource
  *     responses:
  *       '200': 
  *         description: The data about a resource
  *         content:
  *           application/json:
  *             schema: 
  *               type: object
  *               description: The object schema is defined in the corresponding model element of the API  
  *       '400': 
  *         description: Invalid request
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '401': 
  *         description: Unauthorized
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '429': 
  *         description: Too Many Requests
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function getResource(req, res, next) {
	// extraigo parámetros de la URL
	const apiId = req.params.apiId;
	const id = req.query.id;
	const iri = req.query.iri;
	
	// pregenero objeto de respuesta
	const objresp = {};	
	
	// si hay token hay que mirar si es válido para lectura
	if (req.token != null) {
		const valido = validarTokenApi(req.token, apiId, false);
		if (!valido) {
			// sin autorización
			objresp.status = 401;
			objresp.message = 'Unauthorized. Your token is not valid';
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
	}
	
	// compruebo que la api exista
	if (apis[apiId] == null) {
		// no existe la api
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	} 
	
	// compruebo que exista el id correspondiente en el modelo de la configuración	
	const mel = apis[apiId].modelById[id];
	if (mel != null) {
		// compruebo que la iri esté bien formada
		try {
			// lanza una excepción si iri no está bien formada: https://developer.mozilla.org/en-US/docs/Web/API/URL/URL
			new URL(iri); 
		} catch(error) {
			objresp.status = 400;
			objresp.message = 'Invalid request: the "iri" is not well-formatted. ' + error.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
		
		// petición correcta, preparo objeto con la petición
		const obj = {
			api: apis[apiId], // meto la API completa
			id: id,
			iris: [ iri ] // incluyo en un array para resolverlo igual que getResources
		};
		
		try {
			// recupero datos
			const datos = await dataManager.getData(obj, {quuid: req.quuid, apiId});
			// incorporo cachedResources y rasterReads para el log
			res.cachedResources = datos.cachedResources;
			res.rasterReads = datos.rasterReads;
			// incorporo consultas para el log
			//res.numberOfQueries = datos.numberOfQueries;
			//res.allQueries = datos.allQueries;			
			// si hay salida la devuelvo
			if (datos.data != null && datos.data.length == 1) {
				res.type('json');
				res.send( datos.data[0] );
				return;
			}

		} catch(err) {
			// errores del cliente (4xx, p.ej. 400 o 429), en otro caso habrá que asumir que el error es del servidor
			objresp.status = errorStatus(err);
			objresp.message = 'Extraction error: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);			
			//console.error(err.stack);
			
			return;
		}
	} else {
		// mel no encontrado => id incorrecto
		objresp.status = 400;
		objresp.message = 'Invalid request: the "id" does not exist in the API model';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// si llega aquí la petición es incorrecta (no debería llegar nunca)
	objresp.status = 400;
	objresp.message = 'Invalid request: include the "id" of an existing model element and the "iri" of the resource to retrieve';
	res.errorMessage = objresp.message;
	res.status(objresp.status).send(objresp);
	return;	
}


/** 
  * @swagger 
  * /apis/{apiId}/resources: 
  *   get: 
  *     summary: Get the data about a set of resources from a configured API
  *     security:
  *       - BasicAuth: []
  *       - BearerAuth: []
  *     tags: 
  *       - resource
  *     operationId: getResources
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *         description: The id of the API
  *       - name: id
  *         in: query
  *         required: true
  *         schema:
  *           type: string
  *         description: The id of a model element defined in the API
  *       - name: iris
  *         in: query
  *         required: true
  *         schema:
  *           type: array
  *           items:
  *             type: string
  *         allowReserved: true # para que no se queje el validador
  *         description: The IRIs of the resources (can be abbreviated if `nspref` is used)
  *       - name: ns
  *         in: query
  *         required: false
  *         schema:
  *           type: string
  *           format: uri
  *         allowReserved: true # para que no se queje el validador
  *         description: The namespace IRI of the prefix `nspref`
  *       - name: nspref
  *         in: query
  *         required: false
  *         schema:
  *           type: string
  *         description: The label of the prefix (can be used to abbreviate `iris`)
  *     responses:
  *       '200': 
  *         description: The data about the set of resources
  *         content:
  *           application/json:
  *             schema: 
  *               type: array
  *               items:
  *                 type: object
  *                 description: The object schema is defined in the corresponding model element of the API  
  *       '400': 
  *         description: Invalid request
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '401': 
  *         description: Unauthorized
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '429': 
  *         description: Too Many Requests
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function getResources(req, res, next) {
	// extraigo parámetros de la URL
	const apiId = req.params.apiId;
	const id = req.query.id;
	const iris = req.query.iris;
	
	// pregenero objeto de respuesta
	const objresp = {};
	
	// si hay token hay que mirar si es válido para lectura
	if (req.token != null) {
		const valido = validarTokenApi(req.token, apiId, false);
		if (!valido) {
			// sin autorización
			objresp.status = 401;
			objresp.message = 'Unauthorized. Your token is not valid';
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
	}
	
	// compruebo que la api exista
	if (apis[apiId] == null) {
		// no existe la api
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
		
	// compruebo que exista el id correspondiente en el modelo de la configuración
	const mel = apis[apiId].modelById[id];
	if (mel != null) {
		// el tipo es correcto, miro si hay namespace
		const ns = req.query.ns;
		const nspref = req.query.nspref;
		if (ns != null && nspref != null) {
			// hago las sustituciones que hagan falta
			const nsprefplus = nspref + ':';
			for (let i=0; i<iris.length; i++) {
				if (iris[i].startsWith( nsprefplus ))
					iris[i] = iris[i].replace( nsprefplus, ns );
			}
		}
		
		// dic-26: limito el número de iris por petición
		const maxIris = config.defaultOptions?.endpoints?.resourcePage?.max ?? 300;
		if (iris.length > maxIris) {
			objresp.status = 400;
			objresp.message = `Invalid request: too many "iris" (${iris.length}, max. ${maxIris})`;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
		
		// compruebo que las iris estén bien formadas
		try {
			for (const iri of iris) {
				// lanza una excepción si iri no está bien formada: https://developer.mozilla.org/en-US/docs/Web/API/URL/URL
				new URL(iri);
			}
		} catch(error) {
			objresp.status = 400;
			objresp.message = 'Invalid request: some of the "iris" are not well-formatted. ' + error.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}			
		
		// petición correcta, preparo objeto con la petición
		const obj = {
			api: apis[apiId], // meto la API completa
			id: id,
			iris: [...new Set(iris)] // quito posibles repeticiones
		};

		try {
			// recupero datos
			const datos = await dataManager.getData(obj, {quuid: req.quuid, apiId});
			// incorporo cachedResources y rasterReads para el log
			res.cachedResources = datos.cachedResources;
			res.rasterReads = datos.rasterReads;
			// incorporo consultas para el log
			//res.numberOfQueries = datos.numberOfQueries;
			//res.allQueries = datos.allQueries;			
			// si hay salida la devuelvo
			if (datos.data != null) {
				res.type('json');
				res.send( datos.data );
				return;
			}	
		} catch(err) {			
			// errores del cliente (4xx, p.ej. 400 o 429), en otro caso habrá que asumir que el error es del servidor
			objresp.status = errorStatus(err);
			objresp.message = 'Extraction error: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			//console.error(err.stack);
			return;
		}
	} else {
		// mel no encontrado => id incorrecto
		objresp.status = 400;
		objresp.message = 'Invalid request: the "id" does not exist in the API model';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// si llega aquí la petición es incorrecta (no debería llegar nunca)
	objresp.status = 400;
	objresp.message = 'Invalid request: include the "id" of an existing model element, a list of "iris" of the resource to retrieve, and optionally a namespace "ns" with prefix "nspref"';
	res.errorMessage = objresp.message;
	res.status(objresp.status).send(objresp);
	return;	
}




// FUNCIÓN PARA RESPONDER A UNA CONSULTA
/** 
  * @swagger 
  * /apis/{apiId}/query: 
  *   get: 
  *     summary: Send a parametrized query as configured in an API
  *     security:
  *       - BasicAuth: []
  *       - BearerAuth: []
  *     description: |
  *       This operation needs to reference a valid query template (parameter `id`) in the API. 
  *       Note that a query template may define parameters (and some MAY BE REQUIRED). These parameters 
  *       can be provided as query parameters in the URL
  *     tags: 
  *       - query
  *     operationId: answerQuery
  *     parameters:
  *       - name: apiId
  *         in: path
  *         required: true
  *         schema:
  *           type: string
  *         description: The id of the API
  *       - name: id
  *         in: query
  *         required: true
  *         schema:
  *           type: string
  *         description: The id of a query template element defined in the API
  *     responses:
  *       '200': 
  *         description: The answer to the submitted parametrized query
  *         content:
  *           application/json:
  *             schema: 
  *               type: object  
  *               additionalProperties: false
  *               properties:
  *                 head:
  *                   type: object
  *                 results:
  *                   type: object
  *                 query:
  *                   type: string  
  *               required: [head, results, query]
  *               description: |
  *                 The query results, as defined in https://www.w3.org/TR/rdf-sparql-json-res/
  *                 The executed query is included in the returned object
  *       '400': 
  *         description: Invalid request
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '401': 
  *         description: Unauthorized
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '404': 
  *         description: API not found
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  *       '429': 
  *         description: Too Many Requests
  *         content:
  *           application/json:
  *             schema: 
  *               $ref: '#/components/schemas/ApiResponse'
  */
async function answerQuery(req, res, next) {
	// extraigo parámetros de la URL
	const apiId = req.params.apiId;
	const id = req.query.id;
		
	// pregenero objeto de respuesta
	const objresp = {};
	
	// si hay token hay que mirar si es válido para lectura
	if (req.token != null) {
		const valido = validarTokenApi(req.token, apiId, false);
		if (!valido) {
			// sin autorización
			objresp.status = 401;
			objresp.message = 'Unauthorized. Your token is not valid';
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
	}
	
	// compruebo que la api exista
	if (apis[apiId] == null) {
		// no existe la api
		objresp.status = 404;
		objresp.message = 'API not found: "' + apiId + '" is not registered';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	} 
	
	// recupero la plantilla de la consulta
	const qtemp = apis[apiId].qtempsById[id];	
	if (qtemp != null) {	
		// preparo objeto auxiliar para la consulta
		const aux = {};
		// meto cada parámetro en el objeto auxiliar
		for (let i=0; i<qtemp.parameters.length; i++) {				
			const par = qtemp.parameters[i];
			// si existe el parámetro en la petición...
			if (req.query[par.label] != null)
				aux[par.label] = req.query[par.label];
		}
		// valido parámetros de la consulta (y hago conversiones de parámetros si hace falta)
		try {
			modelValidator.validateQuery(qtemp, aux);
		} catch(err) {
			objresp.status = 400;
			objresp.message = 'Invalid request: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);
			return;
		}
		
		// obtengo endpoint
		//const endpoint = apis[apiId].endpointsById[qtemp.endpoint];
		try {
			// obtengo resultados de la consulta
			const datos = await dataManager.answerQuery(apis[apiId], qtemp, aux, {quuid: req.quuid, apiId});
		
			// si hay salida la devuelvo
			if (datos != null) {
				res.type('json');
				// incorporo si está cacheado y rasterReads para el log
				res.cachedQuery = datos.cachedQuery;
				res.rasterReads = datos.rasterReads;
				res.send( datos.data );
				return;
			}
			else { // 2024-6-12: si no devuelve datos hay un problema
				// console.warn("NO HAY DATOS, NI SIQUIERA LA CONSULTA");
				objresp.status = 500;
				objresp.message = 'There was a problem with the endpoint. The response was empty. Please try again';
				res.errorMessage = objresp.message;
				res.status(objresp.status).send(objresp);
			}
		} catch(err) {
			// errores del cliente (4xx, p.ej. 400 o 429), en otro caso habrá que asumir que el error es del servidor
			objresp.status = errorStatus(err);
			objresp.message = 'Query error: ' + err.message;
			res.errorMessage = objresp.message;
			res.status(objresp.status).send(objresp);			
			//console.error(err.stack);
			
			return;
		}
	} else {
		// qtemp no encontrado => id incorrecto
		objresp.status = 400;
		objresp.message = 'Invalid request: the "id" does not exist in the API queryTemplates';
		res.errorMessage = objresp.message;
		res.status(objresp.status).send(objresp);
		return;
	}
	
	// si llega aquí la petición es incorrecta (no llegará nunca)
	objresp.status = 400;
	objresp.message = 'Invalid request: include the "id" of an existing query template with the required "parameters"';
	res.errorMessage = objresp.message;
	res.status(objresp.status).send(objresp);
	return;	
}



module.exports = {
	init,
	
	getIndex,
	
	retrieveUser,
	checkCredentials,
	getUsers,
	getUser,
	postUser,
	activateUser,
	putUser,
	deleteUser,

	getApis,
	getApi,
	getApiOpenapi,
	apiSpec,
	putApi,
	regenerateTokens,
	cleanCacheApi,
	deleteApi,
	
	getResource,
	getResources,
	
	answerQuery
}