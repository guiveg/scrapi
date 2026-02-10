const config = require('../data/config');
const sparqlClient = require('./sparqlClient');
const queryTemplates = require('../data/queryTemplates'); // para preparar las consultas
const util = require('./util'); // para el hash de las consultas

const wcc = require('../data/worldClimConfig.json');
const rasterManager = require('./rasterManager');
const worldClimProcessor = require('./worldClimProcessor');
const mustache = require('mustache');

const pagina = 100; // paginación de consultas

let cachedQueries = {};


// FUNCIÓN PARA RESPONDER A UNA CONSULTA PARAMETRIZADA
async function answerQuery(endpoint, qtemp, aux, qinfo) {
	// preparo objeto con las consultas del endpoint si hace falta
	const esuri = endpoint.sparqlURI;
	if (cachedQueries[esuri] == undefined)
		cachedQueries[esuri] = {};

	// obtengo el hash de las consultas
	const objaux = {
		ep: endpoint,
		qt: qtemp,
		au: aux
	}
	const hash = util.getHash(objaux);
	
	// inicializo salida
	const out = {
		cachedQuery: true,
		rasterReads: 0
	};

	// si no está cacheada hay que hacer la consulta...
	if (cachedQueries[esuri][hash] == undefined) {
		// no hay caché...
		out.cachedQuery = false;
	
		// inicializo caché
		cachedQueries[esuri][hash] = {}; // inicializo
		
		// aquí puenteo la consulta: sólo las definidas en wcc
		if (wcc.queryTemplates.includes(qtemp.id)) 		
			[out.rasterReads, cachedQueries[esuri][hash].datos] = await worldClimProcessor.answerQuery(endpoint, qtemp, aux, qinfo);
		else
			cachedQueries[esuri][hash].datos = await sparqlClient.queryEndpoint(endpoint, qtemp.template, aux, qinfo);
		cachedQueries[esuri][hash].timestampCache = new Date().getTime();
		// 2024-6-12: si no devuelve datos hay un problema
		if (!cachedQueries[esuri][hash].datos) {
			// no guardo datos y devuelvo null (se tratará en el apiManager)
			delete cachedQueries[esuri][hash];
			return null;
		}
	}
	
	// incluyo los datos
	out.datos = cachedQueries[esuri][hash].datos;
	
	// devuelvo
	return out;
}

// FUNCIÓN PARA LIMPIAR LA CACHÉ DE CONSULTAS POR THRESHOLD
function cleanCachedQueries(timeThreshold) {
	// obtengo timestamp límite para borrar de la caché
	const timeNow = new Date().getTime();
	// inicializo
	let summary = {
		inspected: 0,
		cleaned: 0		
	};
	// itero por cada esuri
	for (let esuri in cachedQueries) {
		// consultas a borrar
		let hashesBorrar = [];	
		for (let hash in cachedQueries[esuri]) {
			summary.inspected++; // una consulta más inspeccionada...
			if (cachedQueries[esuri][hash].timestampCache < timeThreshold)
				hashesBorrar.push(hash); // incluyo en la lista de borrrados
		}
		// actualizo borrados
		summary.cleaned += hashesBorrar.length;
		// y los borro de la caché
		for (let i=0; i<hashesBorrar.length; i++)
			delete cachedQueries[esuri][hashesBorrar[i]];	
	}	
	return summary;
}

// FUNCIÓN PARA LIMPIAR LA CACHÉ DE CONSULTAS POR ENDPOINT
// se usa en las escrituras para limpiar las consultas cacheadas
function cleanCachedQueriesEndpoint(esuri) {
	cachedQueries[esuri] = {};
}


// FUNCIÓN GENERAL PARA OBTENER DATOS
// obtengo datos de un conjunto de iris de un determinado tipo
// se utiliza el modelo de la caché para ver qué datos extraer
async function getData(obj, qinfo, writeonlytoo) {
	// modificación para tipos de elementos writeonly
	if (writeonlytoo == undefined)
		writeonlytoo = false;

	// compruebo si el tipo de datos existe en el modelo
	//let mel = _.find(obj.api.config.model, (el) => el.id === obj.id);
	const mel = obj.api.config.model.find((el) => el.id === obj.id);
	if (mel == undefined)
		throw Error("Check your model, incorrect data type => " + obj.id);
	
	//console.log(mel);
	
	// inicializo la salida
	const salida = {
		cachedResources: 0,
		rasterReads: 0,
		data: []	
	}
	
	// me baso en wcc
	const wconfig = wcc.config
	const wcel = wcc.model[mel.id];
	//console.log(wcel);
	
	// procedimiento:
	// 1) Primera pasada para preparar las representaciones de los recursos sin acceso a rasters
	// 2) Proceso los rasters para incluir los valores
	// 3) Segunda pasada para incluir las representaciones y postcondiciones
	
	// 1) Primera pasada para preparar las representaciones de los recursos sin acceso a rasters	
	// inicializo un timestamp para la caché
	const tc = new Date().getTime();
	// inicializo el objeto de rasters
	let objrasters = [];
	for (const key in wcel.template) {
		if (wcel.template[key].type === "raster") {
			objrasters.push({
				"key" : key,
				"pathTemplate" : wcel.template[key].pathTemplate,
				"paths" : {}
			});
		}
	}
	// vamos con la primera pasada de las iris
	const cachediris = {}; // marco los cacheados para no pasar varias veces las postcondiciones
	for (const iri of obj.iris) {
		if (obj.api.cache[mel.id][iri]) {
			cachediris[iri] = true;
			salida.cachedResources++;
		}	
		else { // si no está en la caché hay que obtener los datos
			// inicializo el recurso
			obj.api.cache[mel.id][iri] = {
				"iri" : iri ,
				"timestampCache" : tc ,
				"json" : { "iri" : iri }
			};
			const target = obj.api.cache[mel.id][iri];
			
			// preparo objeto de parámetros
			const pars = {};
			if (wcel.regex) {
				const regexPars = wcel.regexPars.map( el => el.par );
				
				// preparo expresión regular
				const re = new RegExp(wcel.regex);
				
				// la activo con la iri del recurso
				const match = iri.match(re);
				//console.log("match: ", match);
				
				if (match) {
					// match[0] es el match completo; los grupos empiezan en 1
					const groups = match.slice(1);
					wcel.regexPars.forEach( (def, i) => {
						if (def.type === 'number')
							pars[def.par] = groups[i]? Number(groups[i]) : null;
						else
							pars[def.par] = groups[i];
					});
					
					// proceso configPars
					if (wcel.configPars) {
						for (const op of wcel.configPars) {
							let val = wconfig[op.key0];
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
					if (wcel.checks) {
						for (const check of wcel.checks) {
							const checkexpr = mustache.render(check, pars);
							if (!eval(checkexpr)) {
								pasachecks = false;
								break;	
							}
						}
					}
					
					// proceso exprPars si pasó los checks
					if (pasachecks && wcel.exprPars) {
						for (const exprel of wcel.exprPars) {
							// paso el mustache a la expresión
							const expr = mustache.render(exprel.value, pars);							
							// extraigo el valor
							pars[exprel.par] = eval(expr);
						}
					}
					
					//console.log("pars: ", pars);
					
					// preparo la representación siguiendo la plantilla
					if (pasachecks) {
						for (const key in wcel.template) {
							try { // si falla un elemento lo elimino
								// obtengo el elemento de la plantilla
								const tel = wcel.template[key];
								
								// si es un raster apunto al recurso para extraer los datos luego
								if (tel.type === 'raster') {
									const orel = objrasters.find( el => el.key === key);									
									// preparo el path
									const path = mustache.render(orel.pathTemplate, pars);									
									// inicializo el path si hace falta
									if (!orel.paths[path]) {
										orel.paths[path] = {
											"iris" : [],
											"cols" : [],
											"rows" : []											
										};
									}
									// guardo el recurso										
									orel.paths[path].iris.push(iri);
									orel.paths[path].cols.push(pars.column);
									orel.paths[path].rows.push(pars.row);
								}
								else {
									// extraigo el valor con Mustache
									target.json[key] = mustache.render(tel.value, pars);
							
									//console.log(key, target.json[key]);
							
									// hago manipulaciones dependiendo del caso
									if (tel.type === 'number')
										target.json[key] = Number(target.json[key]);								
									else if (tel.type === 'json') // si es un json...
										target.json[key] = JSON.parse(target.json[key]);
									else if (tel.type === 'expr') // y si es una expresión...
										target.json[key] = eval(target.json[key]);
								}														
							} catch(err) { // ante un error simplemente elimino el valor
								//console.log(err); // TODO: quitar
								delete target.json[key];					
							}
						}
					}					
				}
			}
		}
	}
	
	// 2) Proceso los rasters para incluir los valores	
	//console.log("objrasters: ", objrasters);
	for (const objr of objrasters) {
		for (const path in objr.paths) {
			if (objr.paths[path].iris.length > 0) {				
				try {
					const pixels = await rasterManager.getPixels(path, 
						objr.paths[path].rows, objr.paths[path].cols);
					// incremento num de rasters leídos
					salida.rasterReads++;
					// guardo si hay valor
					for (let i=0; i<objr.paths[path].iris.length; i++) {
						if (pixels[i] != null) {
							const iri = objr.paths[path].iris[i];
							const target = obj.api.cache[mel.id][iri];
							target.json[objr.key] = pixels[i];
						}
					}
				} catch(err) {
					// si falla no hago nada, ni siquiera muestro el error
					// esto es porque puedo pedir rasters que no existan
					//console.log(err);					
				}
			}
		}
	}
	
	// 3) Segunda pasada para incluir las representaciones y postcondiciones
	for (const iri of obj.iris) {		
		const target = obj.api.cache[mel.id][iri];
		
		// proceso postcondiciones SI NO ESTABA CACHEADO
		if (!cachediris[iri] && wcel.postconditions) {
			for (const pc of wcel.postconditions) {			
				//console.log(target.json);			
				//console.log(pc);
				eval(pc);
			}
		}
		
		// incluyo el json
		salida.data.push(target.json);
	}
	
	// devuelvo la salida
	return salida;
}

// soporte a herencias
// devuelvo un mel extendido a partir de las herencias
function getExtendedMel(apiconfig, mel) {
	if (mel.extends === undefined) // caso sin herencias
		return mel;
	// caso con herencias, preparamos un nuevo mel	
	let melext = {
		"id": mel.id,
		"dprops": [ ],
		"oprops": [ ],      
	    "types": [ ]
	};
	let melev = mel;
	while (melev != null) {
		// combinación de dprops, oprops y otypes
		melext.dprops = melext.dprops.concat(melev.dprops);
		melext.oprops = melext.oprops.concat(melev.oprops);
		melext.types = melext.types.concat(melev.types);
		if (melev.extends != undefined) // siguiente elemento
			//melev = _.find(apiconfig.model, (el) => el.id === melev.extends);
			melev = apiconfig.model.find(el => el.id === melev.extends);
		else 
			melev = null;
	} 	
	return melext;
}

module.exports = {
	answerQuery,
	getData,
	getExtendedMel,
	cleanCachedQueries,
	cleanCachedQueriesEndpoint
}