const config = require('../data/config');
//const dlc = require('../data/dasolidarConfig.json');
//const dasolidarProcessor = require('./dasolidarProcessor');
const rasterManager = require('./rasterManager');
const util = require('./util'); // para el hash de las consultas
const logger = require('./logger'); // para el logging
const proj4 = require('proj4'); // lo usan las expresiones de las configuraciones (eval); EPSG:25830 se define en gridGeometry
const mustache = require('mustache');
const { LRUCache } = require('lru-cache');

// cargo configuraciones y procesadores
const apiconfs = {
	worldclim : require('../data/worldClimConfig.json'),
	dasolidar : require('../data/dasolidarConfig.json')
}
const processors = {
	worldclim : require('./worldClimProcessor'),
	dasolidar : require('./dasolidarProcessor')
}

// CACHÉ
// inicializo la caché => global para todo CRAFTS
const cache = new LRUCache({
	maxSize: config.defaultOptions.cache.maxSize,
	sizeCalculation: obj =>	Buffer.byteLength(JSON.stringify(obj), "utf8"),
	ttl: config.defaultOptions.cache.ttl,
	ttlAutopurge: config.defaultOptions.cache.ttlAutopurge,
	updateAgeOnGet: config.defaultOptions.cache.updateAgeOnGet,
	// mantenimiento del índice con el borrado aquí
	dispose(value, key, reason) {
		const parts = key.split("|");
		// sólo debería habe 3 partes
		if (parts.length !== 3)
	        return;
		if (parts[1] === "__Q__") // consulta parametrizada
			cacheQtempsIndex[parts[0]]?.delete(parts[2]);
		else // recurso
			cacheModelIndex[parts[0]]?.[parts[1]]?.delete(parts[2]);

		/* log de recursos
		if (parts[1] !== "__Q__") {
		logger.debug({
			apiId: parts[0],
			type: parts[1] === "__Q__" ? "query-template" : "resource",
			key,
			reason,
			info: "Cache entry removed and index updated"
		});
		}*/
	}
});

// ÍNDICE CACHÉ
// inicializo cacheModelIndex y cacheQtempsIndex => global para todo CRAFTS
const cacheModelIndex = Object.create(null);
const cacheQtempsIndex = Object.create(null);


// LIMPIEZA DE LA CACHÉ POR API
function cleanAPICache(apiId, onlyQT) {
	// onlyQT se usa tras las actualizaciones de recursos
	if (apiId == null)
		return;
	if (!cacheModelIndex[apiId] && !cacheQtempsIndex[apiId])
	    return;
	//console.log(`Cleaning cache for API ${apiId}`);
	const start = Date.now();
	let ne = 0;
	let nq = 0;
	// primero vacío los recursos de la caché, usando el índice
	if (!onlyQT && cacheModelIndex[apiId]) {
		for (const melId in cacheModelIndex[apiId]) {
			for (const iri of [...cacheModelIndex[apiId][melId]]) {
				const key = `${apiId}|${melId}|${iri}`;
				cache.delete(key);
				ne++;
			}
		}
		// borro el índice de recursos de la api
		delete cacheModelIndex[apiId];
	}
	// en todos casos vacío las consultas parametrizadas
	if (cacheQtempsIndex[apiId]) {
		for (const hash of [...cacheQtempsIndex[apiId]]) {		
			const key = `${apiId}|__Q__|${hash}`;
			cache.delete(key);
			nq++;
		}
		// borro el índice de consultas de la api
		delete cacheQtempsIndex[apiId];
	}
	// log
	const elapsed = Date.now() - start;
	logger.debug({
		apiId,
		nents: ne,
		nqueries: nq,
		elapsed,
		info: 'API cache cleaned'
	});
}


// FUNCIÓN PARA RESPONDER A UNA CONSULTA PARAMETRIZADA
async function answerQuery(api, qtemp, aux, qinfo) {
	// 2021-02-02: cacheo consultas
	// 2021-07-12: reajusto el cacheo de consultas, agrupando por cada uri del punto sparql (esuri)
	// oct-26: cacheo por api
	
	// cojo el apiId por comodidad
	const apiId = api.config.apiId;
	
	// recupero el endpoint
	const endpoint = api.endpointsById[qtemp.endpoint];

	// obtengo el hash de la consulta
	const objaux = {
		ep: endpoint,
		qt: qtemp,
		au: aux
	}
	const hash = util.getHash(objaux);
	
	// preparo la clave con el id de la api y el hash
	const key = `${apiId}|__Q__|${hash}`;
	
	// recupero de la caché
	const getOptions = api.config.options?.cache?.querySliding == null ? 
		{} : { updateAgeOnGet: api.config.options.cache.querySliding };
	const salida = {
		data: qinfo.nocache? null : cache.get(key, getOptions),
		cachedQuery : true,
		rasterReads: 0
	};
	
	// si no está en la caché, hay que hacer la consulta
	if (!salida.data) {	
		// compruebo que la consulta está definida en la configuración
		if (apiconfs[apiId].queryTemplates.includes(qtemp.id)) {
			const result = await processors[apiId].answerQuery(endpoint, qtemp, aux, qinfo);
			salida.data = result.data;
			salida.rasterReads = result.rasterReads ?? 0;
		}
		
		// caso null, sólo aplicaría si no hay soporte a la consulta
		if (!salida.data)
			return null;
			
		// actualizo la caché
		if (!qinfo.nocache) {
			salida.cachedQuery = false;
			const setOptions = api.config.options?.cache?.queryTTL == null ? 
				{} : { ttl: api.config.options.cache.queryTTL };
			cache.set(key, salida.data, setOptions);
			// actualizo el índice
			cacheQtempsIndex[apiId] ??= new Set();
			cacheQtempsIndex[apiId].add(hash);
		}
	}
	
	return salida;
}


// FUNCIÓN GENERAL PARA OBTENER DATOS
// obtengo datos de un conjunto de iris de un determinado tipo
// se utiliza el modelo de la caché para ver qué datos extraer
async function getData(obj, qinfo, writeonlytoo) {
	// 2021-mar modificación para tipos de elementos writeonly
	if (writeonlytoo == null)
		writeonlytoo = false;

	// compruebo si el tipo de datos existe en el modelo crafts
	const mel = obj.api.modelById[obj.id];
	if (mel == null)
		throw Error("Check your model, incorrect data type => " + obj.id);
	
	// tipo correcto, inicializo la salida
	const salida = {
		cachedResources: 0,
		rasterReads: 0,
		data: []
	};
	
	// recupero la configuración de la api y del modelo raster
	const apiId = obj.api.config.apiId;
	const apiconf = apiconfs[apiId].config;
	const confmel = apiconfs[apiId].model[mel.id];
	
	// inicializaciones caché
	const getOptions = obj.api.config.options?.cache?.resourceSliding == null ? 
		{} : { updateAgeOnGet: obj.api.config.options.cache.resourceSliding };
	const setOptions = obj.api.config.options?.cache?.resourceTTL == null ? 
		{} : { ttl: obj.api.config.options.cache.resourceTTL };
	cacheModelIndex[apiId] ??= Object.create(null);
	cacheModelIndex[apiId][mel.id] ??= new Set();
	const melIndex = cacheModelIndex[apiId][mel.id];
	const keypref = `${apiId}|${mel.id}|`;	
	
	// procedimiento:
	// 1) Primera pasada para preparar las representaciones de los recursos sin acceso a rasters
	// 2) Proceso los rasters para incluir los valores
	// 3) Segunda pasada para incluir las representaciones y postcondiciones
	
	// 1) Primera pasada para preparar las representaciones de los recursos sin acceso a rasters	
	// inicializo el array de rasters
	let objrasters = [];
	for (const key in confmel.template) {
		if (confmel.template[key].type === "raster") {
			objrasters.push({
				"key" : key,
				"pathTemplate" : confmel.template[key].pathTemplate,
				"paths" : {}
			});
		}
	}
	// vamos con la primera pasada de las iris
	const guardar = Object.create(null); // meto aquí los objetos a guardar (los no cacheados)
	// dic-26: recupero ya aquí los recursos cacheados (antes se leían en la tercera pasada,
	// tras los await, y podían haber salido de la caché entretanto)
	const cacheados = Object.create(null);
	for (const iri of obj.iris) {
		const cached = melIndex.has(iri) ? cache.get(keypref + iri, getOptions) : undefined;
		if (cached !== undefined) {
			cacheados[iri] = cached;
			salida.cachedResources++; // para logging
		}
		else { // si no está en la caché hay que obtener los datos
			// inicializo el recurso
			guardar[iri] = {
				"iri" : iri ,
				"json" : { "iri" : iri }
			};
			
			// preparo objeto de parámetros
			const pars = {};
			if (confmel.regex) {
				const regexPars = confmel.regexPars.map( el => el.par );
				
				// preparo expresión regular
				const re = new RegExp(confmel.regex);
				
				// la activo con la iri del recurso
				const match = iri.match(re);
				//console.log("match: ", match);
				
				if (match) {
					// match[0] es el match completo; los grupos empiezan en 1
					const groups = match.slice(1);
					confmel.regexPars.forEach( (def, i) => {
						if (def.type === 'number')
							pars[def.par] = groups[i]? Number(groups[i]) : null;
						else
							pars[def.par] = groups[i];
					});
					
					// proceso configPars
					if (confmel.configPars) {
						for (const op of confmel.configPars) {
							let val = apiconf[op.key0];
							// extraigo el valor en key1 (si existe)
							if (op.key1 != null && Number.isInteger(op.key1)) 
								val = val[op.key1]; // lo tomo como un array
							else if (op.key1) // cadena con mustache
								val = val[mustache.render(op.key1, pars)];
							// guardo
							pars[op.par] = val;
						}
					}
					
					// hago los checks
					let pasachecks = true;
					if (confmel.checks) {
						for (const check of confmel.checks) {
							const checkexpr = mustache.render(check, pars);
							//console.log(checkexpr + " > ", eval(checkexpr));
							if (!eval(checkexpr)) {
								pasachecks = false;
								break;	
							}
						}
					}
					
					// proceso exprPars si pasó los checks
					if (pasachecks && confmel.exprPars) {
						for (const exprel of confmel.exprPars) {
							// paso el mustache a la expresión
							const expr = mustache.render(exprel.value, pars);
												
							//console.log(exprel.par); // 
							//console.log(expr); //												
							
							// extraigo el valor
							pars[exprel.par] = eval(expr);
						}
					}
					
					//console.log("pars: ", pars);
					
					// preparo la representación siguiendo la plantilla
					if (pasachecks) {
						for (const key in confmel.template) {
							try { // si falla un elemento lo elimino
								// obtengo el elemento de la plantilla
								const tel = confmel.template[key];
								// si es un raster apunto al recurso para extraer los datos luego
								if (tel.type === 'raster') {
									const orel = objrasters.find( el => el.key === key);
									// preparo el path
									const path = mustache.render(orel.pathTemplate, pars);
									// si no hay path, continuamos
									if (!path || path === "")
										continue;
									// inicializo el path si es necesario
									orel.paths[path] ??= {};
									// caso "tile"
									if (tel.access === "tile") {
										orel.paths[path].tile ??= {
											"iris": [],
											"requests": []
										};
										// guardo recurso y petición
										orel.paths[path].tile.iris.push(iri);
										orel.paths[path].tile.requests.push( {
											"blockColumn": pars.blockColumn,
											"blockRow": pars.blockRow,
											"block": pars.gridConfig.block
										} );
									}
									else if (tel.access === "pixel") {
										orel.paths[path].pixel ??= {
											"iris": [],
											"requests": []
										};
										// guardo recurso y petición
										orel.paths[path].pixel.iris.push(iri);
										orel.paths[path].pixel.requests.push( {
											"column": pars.column,
											"row": pars.row
										} );
									}
								}
								else {
									// extraigo el valor con Mustache
									guardar[iri].json[key] = mustache.render(tel.value, pars);
							
									//console.log(key, guardar[iri].json[key]); //
							
									// hago manipulaciones dependiendo del caso
									if (tel.type === 'number')
										guardar[iri].json[key] = Number(guardar[iri].json[key]);								
									else if (tel.type === 'json') // si es un json...
										guardar[iri].json[key] = JSON.parse(guardar[iri].json[key]);
									else if (tel.type === 'expr') // y si es una expresión...
										guardar[iri].json[key] = eval(guardar[iri].json[key]);
								}														
							} catch(err) { // ante un error simplemente elimino el valor
								//console.log(err); // 
								delete guardar[iri].json[key];					
							}
						}
					}					
				}
			}
		}
	}
	
	// 2) Proceso los rasters para incluir los valores
	//console.log("objrasters: ", objrasters);
	const readers = {
		tile: rasterManager.readTiles,
		pixel: rasterManager.readPixels
	};
	// dic-26: recursos con alguna lectura fallida (se devuelven, pero no se cachean)
	const fallidos = new Set();
	for (const objr of objrasters) {
		for (const [path, pathObj] of Object.entries(objr.paths)) {
			for (const access of ["tile", "pixel"]) {
				const target = pathObj[access];
				if (!target) 
					continue;				
				let out;
				try {
					out = await readers[access](path, target.requests);
				}
				catch (err) {
					// aquí sólo se ignoran errores de acceso al raster
					// idealmente se distinguirá más adelante ENOENT de otros errores
					logger.error({
						apiId,
						quuid: qinfo?.quuid,
						path,
						access,
						info: 'Raster read failed: ' + err.message
					});
					for (const iri of target.iris)
						fallidos.add(iri);
					continue;
				}
				if (out.results.length !== target.iris.length) {
					throw new Error(
						`Número de resultados inesperado para ${path}: ` +
						`${out.results.length} resultados para ` +
						`${target.iris.length} recursos`);
				}
				salida.rasterReads += out.rasterReads;
				for (let i = 0; i < target.iris.length; i++)
					guardar[target.iris[i]].json[objr.key] = out.results[i];
			}
		}
	}
	
	// 3) Segunda pasada para recuperar las representaciones, tratar las postcondiciones y EL CACHEO
	for (const iri of obj.iris) {
		// inicializo puntero al recurso
		let target = guardar[iri];
		// inicializo clave en la caché
		const key = keypref + iri;
		// target existe si lo acabo de crear
		if (target != null) {
			// proceso postcondiciones si las hay
			if (confmel.postconditions) {
				for (const pc of confmel.postconditions) {			
					//console.log(target.json);			
					//console.log(pc);
					eval(pc);
				}
			}
			// guardo en la caché si no hubo lecturas fallidas
			if (!fallidos.has(iri)) {
				cache.set(key, target, setOptions);
				// actualizo el índice
				melIndex.add(iri);
			}
		}
		else // ya lo recuperé de la caché en la primera pasada
			target = cacheados[iri];		
		
		// incluyo el json en la salida
		salida.data.push(target.json);
	}
	
	// devuelvo la salida
	return salida;
}


// 2021-11-05 soporte a herencias
// devuelvo un mel extendido a partir de las herencias
function getExtendedMel(api, mel) {
	// sept-26: revisado
    const melext = {
        id: mel.id,
        props: [],
        types: [],
        joins: []
    };

    const visited = new Set();
    let melev = mel;

    while (melev) {
        if (visited.has(melev.id))
            throw new Error(`Inheritance cycle detected for ${melev.id}`);

        visited.add(melev.id);

        melext.props.push(...(melev.props || []));
        melext.types.push(...(melev.types || []));
        melext.joins.push(...(melev.joins || []));

        if (melev.extends == null)
            break;

        melev = api.modelById[melev.extends];
        if (!melev)
            throw new Error(`Parent model not found`);
    }

    return melext;
}

module.exports = {
	answerQuery,
	getData,
	cleanAPICache
}