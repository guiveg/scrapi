const _ = require('underscore');
const dataManager = require('./dataManager');

const testiri = 'http://prueba.es';
const testiri2 = 'http://prueba2.es';

// nov-25: meto wtks como cadenas de prueba
const testcad = "POINT(0 0)";
const testcad2 = "POINT(20 20)";

// VALIDACIÓN DE LAS CONFIGURACIONES DE APIS
async function validateAPIConfig(apiconfig, qinfo) {	
	// me aseguro de que haya al menos un endpoint definido (el formato asegurado por openApiValidator)
	if (apiconfig.endpoints.length == 0)
		throw new Error("The configuration has NO endpoint");
		
	// compruebo que funcionen los endpoints definidos
	try {
		let promesas = [];
		let epus = [];
		// pruebo cada endpoint
		for (let i=0; i<apiconfig.endpoints.length; i++) {		
			// comprobación de id no repetido
			for (let j=0; j<i; j++) {
				if (apiconfig.endpoints[i].id === apiconfig.endpoints[j].id)
					throw new Error('Duplicate id in endpoints[' + j + '] and endpoints[' + i + ']');
			}
			// e incluyo promesa "test"
			promesas.push( dataManager.testEndpoint(apiconfig.endpoints[i], "test", qinfo) );
			// si hay sparqlUpdate preparo configuración y hago peticiones de inserción y borrado de datos de prueba
			if (apiconfig.endpoints[i].sparqlUpdate != undefined) {
				// cojo referencias
				const ep = apiconfig.endpoints[i];
				let epu = apiconfig.endpoints[i].sparqlUpdate;
				// incluyo id con coletilla _update
				epu.id = ep.id + "_update";
				// replico info del endpoint contenedor si no estuviera incluida
				if (epu.sparqlURI == undefined && ep.sparqlURI != undefined)
					epu.sparqlURI = ep.sparqlURI;
				if (epu.graphURI == undefined && ep.graphURI != undefined)
					epu.graphURI = ep.graphURI;
				if (epu.httpMethod == undefined && ep.httpMethod != undefined)
					epu.httpMethod = ep.httpMethod;
				if (epu.authInfo == undefined && ep.authInfo != undefined)
					epu.authInfo = ep.authInfo;	
				// preparo promesa "testInsert"
				promesas.push( dataManager.testEndpoint(epu, "testInsert", qinfo) );
				// guardo epu para el borrado y dejar limpio el endpoint
				epus.push(epu);
			}
		}
		// espero a que terminen todas las promesas
		await Promise.all(promesas);
		// promesas de borrado
		promesas = [];
		for (let i=0; i<epus.length; i++) {
			const epu = epus[i];
			// preparo promesa "testDelete"
			promesas.push( dataManager.testEndpoint(epu, "testDelete", qinfo) );
		}
		// espero a que terminen todas las promesas
		await Promise.all(promesas);		
	} catch(err) {
		throw new Error('Some endpoint is not working: ' + err.message);
	}	
	
	// preparo un objeto para consultas de comprobación
	let objr = {};
	objr.api = {}
	objr.api.config = apiconfig;
	objr.api.cache = {};
	_.each(objr.api.config.model, (el) => {
		objr.api.cache[el.id] = {};	
	});
		
	// compruebo que cada elemento del modelo sea correcto (el formato asegurado por openApiValidator)
	for (let i=0; i<apiconfig.model.length; i++) {
		const mel = apiconfig.model[i];
				
		// comprobación de id no repetido
		for (let j=0; j<i; j++) {
			if (apiconfig.model[i].id === apiconfig.model[j].id)
				throw new Error('Duplicate id in model[' + j + '] and model[' + i + ']');
		}
				
		// 2021-11-05 incluyo soporte a herencias
		// compruebo las herencias de mel
		if (mel.extends != undefined) {
			// array con todos los elementos heredados
			let melextids = [];
			let melaux = mel; // inicializo con el mel inicial
			do {
				// compruebo si hay ciclo (funcionará incluso si hay un extends sobre sí mismo)
				if (_.contains(melextids, melaux.id)) // ciclo, aviso en el throw
					throw new Error('Cycle in the model! Check extends from element "' + mel.id + '"');
				// no hay ciclo, incluimos en el array
				melextids.push( melaux.id );
				// si hay extends comprobamos existencia
				if (melaux.extends != undefined) {
					const melauxext = _.find(apiconfig.model, (el) => el.id === melaux.extends);
					if (melauxext == undefined)
						throw new Error('Wrong extends value in element "' + melaux.id + '" of the model');
					// existe, actualizamos melaux
					melaux = melauxext;	
				}			
			} while (melaux.extends != undefined);
		}
				
		// obtengo melext a partir de las herencias
		const melext = dataManager.getExtendedMel(apiconfig, mel);
						
		// combino todos los sublabels (2021-11-05 lo hago con melext)
		let sublabels = _.pluck(melext.oprops, 'label').concat(_.pluck(melext.dprops, 'label'), _.pluck(melext.types, 'label'));
		for (let j=0; j<sublabels.length; j++) {
			// comprobación de labels no repetidas		
			const evlab = sublabels[j];
			// obtengo primer índice del elemento j, si no es el mismo que j hay repetición
			const ind = sublabels.indexOf( evlab );
			if (ind != j)
				throw new Error('Duplicate label "' + sublabels[j] + '" in model[' + i + ']');
				
			// comprobación de label "iri"
			if (evlab === "iri")
				throw new Error('Wrong label name in model[' + i + ']. "iri" is forbidden for a label name');
		}
		
		// para cada oprop... (uso mel para evitar repeticiones)
		for (let oi=0; oi<mel.oprops.length; oi++) {
			const oprop = mel.oprops[oi];

			// comprobación de endpoint existente
			const ep = _.find(apiconfig.endpoints, el => el.id === oprop.endpoint);
			if (ep == undefined)
				throw new Error('Wrong endpoint in model[' + i + '].oprops[' + oi + '].endpoint');
			
			// comprobación de targetId válido
			if (oprop.targetId != undefined) {
				const tmel = _.find(apiconfig.model, el => el.id === oprop.targetId);
				if (tmel == undefined)
					throw new Error('Wrong targetId in model[' + i + '].oprops[' + oi + ']');
			}
			
			// comprobación de targetId existente en caso de embed
			if (oprop.embed != undefined && oprop.embed && oprop.targetId == undefined)
				throw new Error('Missing targetId in model[' + i + '].oprops[' + oi + ']');
			
			// 2021-12-16 comprobación de bindings alternativos
			if (oprop.altResult != undefined && oprop.altVariable == undefined)	
				throw new Error('Missing altVariable in model[' + i + '].oprops[' + oi + ']');
			if (oprop.altResult == undefined && oprop.altVariable != undefined)	
				throw new Error('Missing altResult in model[' + i + '].oprops[' + oi + ']');
			if (oprop.altResult != undefined && oprop.altVariable != undefined)	{
				if (!oprop.altResult.includes("?"+oprop.altVariable))
					throw new Error('Wrong construction of altResult in model[' + i + '].oprops[' + oi + '] (altVariable has to be returned)');
			}
		}
		
		// para cada dprop... (uso mel para evitar repeticiones)
		for (let di=0; di<mel.dprops.length; di++) {
			const dprop = mel.dprops[di];
				
			// comprobación de endpoint existente 
			const ep = _.find(apiconfig.endpoints, el => el.id === dprop.endpoint);
			if (ep == undefined)
				throw new Error('Wrong endpoint in model[' + i + '].dprops[' + di + '].endpoint');
			
			// 2021-12-16 comprobación de bindings alternativos
			if (dprop.altResult != undefined && dprop.altVariable == undefined)	
				throw new Error('Missing altVariable in model[' + i + '].dprops[' + di + ']');
			if (dprop.altResult == undefined && dprop.altVariable != undefined)	
				throw new Error('Missing altResult in model[' + i + '].dprops[' + di + ']');
			if (dprop.altResult != undefined && dprop.altVariable != undefined)	{
				if (!dprop.altResult.includes("?"+dprop.altVariable))
					throw new Error('Wrong construction of altResult in model[' + i + '].dprops[' + di + '] (altVariable has to be returned)');
			}
		}
		
		// para cada type... (uso mel para evitar repeticiones)
		for (let ti=0; ti<mel.types.length; ti++) {
			const type = mel.types[ti];
				
			// comprobación de endpoint existente 
			const ep = _.find(apiconfig.endpoints, el => el.id === type.endpoint);
			if (ep == undefined)
				throw new Error('Wrong endpoint in model[' + i + '].types[' + ti + '].endpoint');
			
			// 2021-12-16 comprobación de bindings alternativos
			if (type.altResult != undefined && type.altVariable == undefined)	
				throw new Error('Missing altVariable in model[' + i + '].types[' + ti + ']');
			if (type.altResult == undefined && type.altVariable != undefined)	
				throw new Error('Missing altResult in model[' + i + '].types[' + ti + ']');
			if (type.altResult != undefined && type.altVariable != undefined)	{
				if (!type.altResult.includes("?"+type.altVariable))
					throw new Error('Wrong construction of altResult in model[' + i + '].types[' + ti + '] (altVariable has to be returned)');
			}
		}
		
		// comprobación de ausencia de ciclos
		checkCycles(apiconfig, mel);
		
		// comprobación de restricciones con consulta de prueba
		objr.id = mel.id;
		objr.iris = [ testiri ];
		try {
			await dataManager.getData(objr, qinfo);
		
		} catch(err) {
			// fallo en la consulta, casi seguro por las restricciones
			throw new Error('Error testing the configuration of model[' + i + ']. Please check the syntax of the embedded restriction elements. This is the message returned from the endpoint: ' + err.message);
		}
	}
	
	// comprobaciones de las plantillas de consultas
	for (let i=0; i<apiconfig.queryTemplates.length; i++) {
		const qt = apiconfig.queryTemplates[i];
			
		// comprobación de id no repetido
		for (let j=0; j<i; j++) {
			if (apiconfig.queryTemplates[i].id === apiconfig.queryTemplates[j].id)
				throw new Error('Duplicate id in queryTemplates[' + j + '] and queryTemplates[' + i + ']');
		}
	
		// comprobación de endpoint existente
		const ep = _.find(apiconfig.endpoints, el => el.id === qt.endpoint);
		if (ep == undefined)
			throw new Error('Wrong endpoint in queryTemplates[' + i + '].endpoint');
		
		// preparo consultas de prueba con todos los parámetros y con sólo los obligatorios
		let qobjtodos = {};
		let qobjobli = {};
		for (let j=0; j<qt.parameters.length; j++) {
			const par = qt.parameters[j];
			// 2021-10-27 incluyo soporte a arrays
			if (par.type.endsWith('[]')) {
				// es un array, extraigo tipo (quitando "[]")
				const tipo = par.type.substring(0, par.type.length -2);
				// preparo arrays con la consulta de prueba				
				switch(tipo) {			
					case "iri":
						qobjtodos[par.label] = [testiri, testiri2];
						if (par.optional == undefined || !par.optional) 
							qobjobli[par.label] = [testiri, testiri2];
						break;
					case "string":
						qobjtodos[par.label] = [testcad, testcad2];
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = [testcad, testcad2];
						break;
					case "integer":
					case "number":
						qobjtodos[par.label] = [1, 2];
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = [1, 2];
						break;
					case "boolean":
						qobjtodos[par.label] = [true, false];
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = [true, false];
						break;			
				}			
			} else {
				// sigo con la consulta de prueba que tenía de antes
				switch(par.type) {			
					case "iri":
						qobjtodos[par.label] = testiri;
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = testiri;
						break;
					case "string":
						qobjtodos[par.label] = testcad;
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = testcad;
						break;
					case "integer":
					case "number":
						qobjtodos[par.label] = 1;
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = 1;
						break;
					case "boolean":
						qobjtodos[par.label] = true;
						if (par.optional == undefined || !par.optional)
							qobjobli[par.label] = true;
						break;			
				}			
			}			
		}
		
		// lanzo consulta qobjtodos
		let qresp;
		try {
			qresp = await dataManager.answerQuery(ep, qt, qobjtodos, qinfo);
		} catch(err) {
			// fallo en la consulta
			throw new Error('Error testing queryTemplates[' + i + ']. Please check the syntax of this template. This is the message returned from the endpoint: ' + err.message);
		}
		
		// compruebo que estén las variables definidas
		for (let j=0; j<qt.variables.length; j++) {
			const variable = qt.variables[j];
			if (!_.contains(qresp.datos.head.vars, variable))
				throw new Error('Variable queryTemplates[' + i + '].variables[' 
					+ j + '] is not defined in the template');
		}
		
		// lanzo consulta qobjobli (para comprobar que funciona bien la opcionalidad)
		try {
			await dataManager.answerQuery(ep, qt, qobjobli, qinfo);
		} catch(err) {
			// fallo en la consulta
			throw new Error('Error testing queryTemplates[' + i + ']. Please check the syntax of this template. This is the message returned from the endpoint: ' + err.message);
		}
	}
	
	return; // no hay más que hacer
}

function checkCycles(apiconfig, mel) {
	// 2011-11-05 rehecho para que funcione con herencias
	// para evitar repeticiones
	const evaluados = [];
	const pendientes = [mel];
	
	while (pendientes.length > 0) {
		// quito primer elemento pendiente
		const evel = pendientes.shift();
		const evelext = dataManager.getExtendedMel(apiconfig, evel); // extendido para las oprops heredadas
		
		// sólo sigo si no lo evalué antes
		if (!_.contains(evaluados, evel)) {
			// obtengo targets de evelext y los incluyo en pendientes
			for (let i=0; i<evelext.oprops.length; i++) {
				const oprop = evelext.oprops[i];
				if (oprop.embed != undefined && oprop.embed && oprop.targetId != undefined) {			
					const tmel = _.find(apiconfig.model, el => el.id === oprop.targetId);
					if (tmel != undefined) {
						// compruebo si hay ciclo (se saldría en el throw)
						if (tmel == mel) 
							throw new Error('Cycle in the model! Check oprops from element "' 
								+ mel.id + '" to "' + evel.id + '" and back to "' + mel.id + '"');
		
						// incluyo tmel en pendientes (si no lo estaba ya)
						if (!_.contains(pendientes, tmel))
							pendientes.push(tmel);
					}		
				}
			}
			// incluyo evel en evaluados
			evaluados.push(evel);
		}		
	}
}


// VALIDACIÓN DE RECURSO
function validateResource(iri, objr, mel, apiconfig, source) {
	// validación de la iri del recurso
	if (objr.iri == undefined)
		throw new Error("Resource data has NO iri at " + source);
	if (objr.iri !== iri)
		throw new Error("Resource data has a wrong iri at " + source);
	try {
		// lanza una excepción si iri no está bien formada: https://developer.mozilla.org/en-US/docs/Web/API/URL/URL
		new URL(iri); 
	} catch(error) {
		throw new Error('The "iri" is not well-formatted. ' + error.message);
	}
	
	// 2021-11-05 trabajo aquí con melext para manejar bien las herencias
	const melext = dataManager.getExtendedMel(apiconfig, mel);		
	
	// validación de las keys del recurso
	// combino todos los sublabels
	let sublabels = _.pluck(melext.oprops, 'label').concat(_.pluck(melext.dprops, 'label'), _.pluck(melext.types, 'label'));
	sublabels.push( "iri" ); // añado iri a la lista
	for (const key in objr) {
		if ( !_.contains(sublabels, key) )
			throw new Error('Key "' + key + '" in resource data (' + source + ') does not exist in the API model');
	}
	
	// validación de las dprops
	for (let i=0; i<melext.dprops.length; i++) {
		const dprop = melext.dprops[i];
		
		// si existe en objr...
		if (objr[dprop.label] != undefined) {
			// validación de endpoint con soporte a SPARQL update
			const ep = _.find(apiconfig.endpoints, el => el.id === dprop.endpoint);
			if (ep.sparqlUpdate == undefined)
				throw new Error('Updating resource data at ' + source + "." + dprop.label + ' requires SPARQL Update support at endpoint ' + ep.id);
		
			// el valor sólo puede ser un literal o un array de literales
			let valores = objr[dprop.label];
			if (!Array.isArray(valores)) { // convierto en array
				valores = [];
				valores.push(objr[dprop.label]);			
			}
			// comprobación de cada uno de los valores
			for (let j=0; j<valores.length; j++) {
				const valor = valores[j];
				if (Array.isArray(valor))
					throw new Error('Bad format of resource data at ' + source + "." + dprop.label + '[' + j + ']');
				if (typeof valor === 'object') {
					// el literal podría ser un objeto con una clave y de valor un literal
					if (Object.keys(valor).length == 1) {
						const mikey = Object.keys(valor)[0];
						if (typeof valor[mikey] !== 'object')
							break; // válido
					}			
					throw new Error('Bad format of resource data at ' + source + "." + dprop.label + '[' + j + ']');
				}
			}
		}	
	}
	
	// validación de los types
	for (let i=0; i<melext.types.length; i++) {
		const type = melext.types[i];
		
		// si existe en objr...
		if (objr[type.label] != undefined) {
			// validación de endpoint con soporte a SPARQL update
			const ep = _.find(apiconfig.endpoints, el => el.id === type.endpoint);
			if (ep.sparqlUpdate == undefined)
				throw new Error('Updating resource data at ' + source + "." + type.label + ' requires SPARQL Update support at endpoint ' + ep.id);
		
			// formateo como array si hace falta
			let valores = objr[type.label];
			if (!Array.isArray(valores)) { // convierto en array
				valores = [];
				valores.push(objr[type.label]);			
			}
			// comprobación de cada uno de los valores
			for (let j=0; j<valores.length; j++) {
				const valor = valores[j];
				if (Array.isArray(valor))
					throw new Error('Bad format of resource data at ' + source + "." + type.label + '[' + j + ']');
				// cada valor sólo puede ser una IRI o un objeto si está embebido
				if (typeof valor !== 'object') {
					try {
						new URL(valor);
					} catch(err) {
						throw new Error('Bad format of resource data at ' + source + "." + type.label + '[' + j + ']' + ': ' + err.message);
					}	
				}
				else { // es un objeto, compruebo que esté bien
					// 2021-mar permito embeber un recurso en un reemplazo
					// tiene que estar embebido en el modelo
					//if (type.embed == undefined || !type.embed)
					//	throw new Error('Bad format of resource data at ' + source + "." + type.label + '[' + j + ']. Cannot embed an object for this API model element');
					// hago comprobación del objeto embebido (llamada recursiva)
					const evel = _.find(apiconfig.model, el => el.id === type.targetId);
					if (evel == undefined)
						throw new Error('Bad format of resource data at ' + source + "." + type.label + '[' + j + ']. Cannot embed an object for this API model element');
					let newsource = source + "." + type.label + "[" + j + "]";					
					validateResource(valor.iri, valor, evel, apiconfig, newsource);
				}
			}
		}
	}
			
	// validación de los oprops
	for (let i=0; i<melext.oprops.length; i++) {
		const oprop = melext.oprops[i];
		
		// si existe en objr...
		if (objr[oprop.label] != undefined) {
			// validación de endpoint con soporte a SPARQL update
			const ep = _.find(apiconfig.endpoints, el => el.id === oprop.endpoint);
			if (ep.sparqlUpdate == undefined)
				throw new Error('Updating resource data at ' + source + "." + oprop.label + ' requires SPARQL Update support at endpoint ' + ep.id);
		
			// formateo como array si hace falta
			let valores = objr[oprop.label];
			if (!Array.isArray(valores)) { // convierto en array
				valores = [];
				valores.push(objr[oprop.label]);			
			}
			// comprobación de cada uno de los valores
			for (let j=0; j<valores.length; j++) {
				const valor = valores[j];
				if (Array.isArray(valor))
					throw new Error('Bad format of resource data at ' + source + "." + oprop.label + '[' + j + ']');
				// cada valor sólo puede ser una IRI o un objeto si está embebido
				if (typeof valor !== 'object') {
					try {
						new URL(valor);
					} catch(err) {
						throw new Error('Bad format of resource data at ' + source + "." + oprop.label + '[' + j + ']' + ': ' + err.message);
					}	
				}
				else { // es un objeto, compruebo que esté bien
					// 2021-mar permito embeber un recurso en un reemplazo
					// tiene que estar embebido en el modelo
					//if (oprop.embed == undefined || !oprop.embed)
					//	throw new Error('Bad format of resource data at ' + source + "." + oprop.label + '[' + j + ']. Cannot embed an object for this API model element');					
					// hago comprobación del objeto embebido (llamada recursiva)
					const evel = _.find(apiconfig.model, el => el.id === oprop.targetId);
					if (evel == undefined)
						throw new Error('Bad format of resource data at ' + source + "." + oprop.label + '[' + j + ']. Cannot embed an object for this API model element');
					let newsource = source + "." + oprop.label + "[" + j + "]";					
					validateResource(valor.iri, valor, evel, apiconfig, newsource);
				}
			}
		}
	}
}




// VALIDACIÓN DE LAS CONSULTAS PARAMETRIZADAS
function validateQuery(qtemp, objpars) {
	// analizo cada parámetro de la plantilla
	for (let i=0; i<qtemp.parameters.length; i++) {				
		const par = qtemp.parameters[i];
		// si existe el parámetro en la petición...
		if (objpars[par.label] != undefined) {
			// 2021-10-27 incluyo soporte a arrays
			let tipo = par.type;
			// ajuste tipo para arrays
			if (par.type.endsWith('[]')) 
				tipo = par.type.substring(0, par.type.length -2);
			else { // si es un array lanzo error
				if (Array.isArray(objpars[par.label])) {
					throw new Error('The value of parameter "' + par.label + 
						'" is not of type "' + par.type + '"');	
				}
			}
			
			// convierto en array para comprobación de parámetros genérica
			let valores = objpars[par.label];
			if (!Array.isArray(valores)) { // convierto en array
				valores = [];
				valores.push(objpars[par.label]);
			}
		
			// compruebo si el parámetro es del tipo adecuado (y convierto a número si hace falta)
			try {
				for (let j=0; j<valores.length; j++) {
					// extraigo valor
					let valor = valores[j];
					// analizo según el tipo
					switch(tipo) {
						case "iri":
							// lanza una excepción si la URL no es válida: https://developer.mozilla.org/en-US/docs/Web/API/URL/URL
							new URL(valor); 
							break;
						case "string":
							if (typeof valor !== "string")
								throw new Error("Invalid type");
							break;
						case "integer":
							// convertimos a un entero (base 10) y comprobamos que la conversión fue bien
							valor = Number.parseInt(valor, 10);
							//console.log( "Valor: " + valor + " - es entero: " + Number.isInteger(valor));
							if ( !Number.isInteger(valor) )
								throw new Error("Invalid type");
							// fue bien, actualizo objpars[par.label] si no es un array
							if (!Array.isArray(objpars[par.label]))
								objpars[par.label] = valor;								
							break;
						case "number":
							// convertimos a número y comprobamos que la conversión fue bien
							valor = Number(valor);
							//console.log( "Valor: " + valor + " - no es un número: " + isNaN(valor));
							if ( isNaN(valor) )	
								throw new Error("Invalid type");							
							// fue bien, actualizo objpars[par.label] si no es un array
							if (!Array.isArray(objpars[par.label]))
								objpars[par.label] = valor;
							break;
						case "boolean":
							// parseo de la cadena
							valor = JSON.parse(valor.toLowerCase());
							//console.log( "Valor: " + req.query[par.label] + " - parseado: " + valor);
							// comprobación de booleano
							if ( valor !== true && valor !== false)
								throw new Error("Invalid type");														
							// fue bien, actualizo objpars[par.label] si no es un array
							if (!Array.isArray(objpars[par.label]))
								objpars[par.label] = valor;
							break;
						default:
							throw new Error("Unknown type");
							break;
					}
				}				
			} catch(error) {
				// tipo de parámetro incorrecto
				throw new Error('The value of parameter "' + par.label + 
					'" is not of type "' + par.type + '"');
			}
		} else if (par.optional == undefined || !par.optional) {
			// petición incorrecta, parámetro requerido
			throw new Error('The query template "' + qtemp.id + 
				'" requires query parameter "' + par.label + '"');
		}			
	}
}


module.exports = {
	validateAPIConfig,
	validateResource,
	validateQuery
}