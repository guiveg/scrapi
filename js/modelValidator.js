const queryTemplate = require('./queryTemplate');

// tipos de los parámetros de las plantillas de consultas (con "[]" para los arrays)
const PARAMETER_TYPES = Object.freeze([ "iri", "string", "integer", "number", "boolean" ]);


// VALIDACIÓN DE LAS CONFIGURACIONES DE APIS
// dic-26: validación propia de SCRAPI
// la de CRAFTS probaba endpoints SPARQL y modelos con props, types y joins, que SCRAPI no usa
// ahora se comprueba que la API sólo declare elementos y consultas que su conjunto de datos sabe resolver
// (dataset es la configuración de data/*Config.json del conjunto de datos de la API, o null si no existe)
function validateApi(api, dataset) {
	const apiconfig = api.config;
	if (dataset == null)
		throw new Error(`There is no dataset "${apiconfig.dataset ?? apiconfig.apiId}" in this server. ` +
			'Use the "dataset" field to indicate the dataset of the API');
	
	// elementos del modelo
	const ids = new Set();
	for (const [i, mel] of apiconfig.model.entries()) {
		if (ids.has(mel.id))
			throw new Error(`Duplicate id "${mel.id}" in model[${i}]`);
		ids.add(mel.id);
		if (dataset.model[mel.id] == null)
			throw new Error(`The model element model[${i}] ("${mel.id}") is not supported by the dataset`);
	}
	
	// plantillas de consultas
	const qids = new Set();
	for (const [i, qt] of apiconfig.queryTemplates.entries()) {
		if (qids.has(qt.id))
			throw new Error(`Duplicate id "${qt.id}" in queryTemplates[${i}]`);
		qids.add(qt.id);
		if (!dataset.queryTemplates.includes(qt.id))
			throw new Error(`The query template queryTemplates[${i}] ("${qt.id}") is not supported by the dataset`);
		if (api.endpointsById[qt.endpoint] == null)
			throw new Error(`Wrong endpoint in queryTemplates[${i}] ("${qt.id}")`);
		// parámetros
		const labels = new Set();
		for (const [j, par] of qt.parameters.entries()) {
			if (labels.has(par.label))
				throw new Error(`Duplicate label "${par.label}" in queryTemplates[${i}].parameters[${j}] ("${qt.id}")`);
			labels.add(par.label);
			const tipo = par.type.endsWith('[]') ? par.type.substring(0, par.type.length - 2) : par.type;
			if (!PARAMETER_TYPES.includes(tipo))
				throw new Error(`Wrong type "${par.type}" in queryTemplates[${i}].parameters[${j}] ("${qt.id}")`);
		}
		// plantilla (dic-26: sintaxis de CRAFTS 3): sólo nombra parámetros y genera una consulta con
		// valores de prueba, con todos los parámetros y sólo con los obligatorios
		try {
			for (const name of queryTemplate.names(qt.template)) {
				if (!labels.has(name))
					throw new Error(`"${name}" is not a parameter of the template`);
			}
			for (const values of templateTestValues(qt))
				queryTemplate.toSparql(qt, values);
		} catch(err) {
			throw new Error(`Wrong template in queryTemplates[${i}] ("${qt.id}"): ${err.message}`);
		}
	}
}


// valores de prueba de una plantilla: con todos los parámetros y sólo con los obligatorios
function templateTestValues(qt) {
	const all = {};
	const required = {};
	for (const par of qt.parameters) {
		const tipo = par.type.replace('[]', '');
		const value = tipo === 'iri' ? 'http://example.org/test' : tipo === 'string' ? 'test' : tipo === 'boolean' ? true : 1;
		all[par.label] = par.type.endsWith('[]') ? [value] : value;
		if (par.optional !== true)
			required[par.label] = all[par.label];
	}
	return [all, required];
}


// VALIDACIÓN DE LOS PARÁMETROS DE UNA CONSULTA
function validateQuery(qtemp, objpars) {
	// analizo cada parámetro de la plantilla
	for (const par of qtemp.parameters) {
		// si existe el parámetro en la petición...
		if (objpars[par.label] != null) {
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
			// dic-26: un parámetro de lista queda siempre como array (también con un solo valor), con
			// cada valor convertido, como lo espera la plantilla (js/queryTemplate.js)
			let valores = objpars[par.label];
			if (!Array.isArray(valores)) // convierto en array
				valores = [objpars[par.label]];
			if (par.type.endsWith('[]'))
				objpars[par.label] = valores = [...valores];
		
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
							// convertimos a número y comprobamos que es un entero
							valor = Number(valor);
							//console.log( "Valor: " + valor + " - es entero: " + Number.isInteger(valor));
							if ( !Number.isInteger(valor) )
								throw new Error("Invalid type");
							// fue bien, actualizo el valor (dic-26: también en las listas)
							if (Array.isArray(objpars[par.label]))
								valores[j] = valor;
							else
								objpars[par.label] = valor;								
							break;
						case "number":
							// convertimos a número y comprobamos que la conversión fue bien
							valor = Number(valor);
							//console.log( "Valor: " + valor + " - no es un número: " + isNaN(valor));
							if ( isNaN(valor) )	
								throw new Error("Invalid type");							
							// fue bien, actualizo el valor (dic-26: también en las listas)
							if (Array.isArray(objpars[par.label]))
								valores[j] = valor;
							else
								objpars[par.label] = valor;
							break;
						case "boolean":
							// parseo de la cadena
							valor = JSON.parse(valor.toLowerCase());
							//console.log( "Valor: " + req.query[par.label] + " - parseado: " + valor);
							// comprobación de booleano
							if (valor !== true && valor !== false)
								throw new Error("Invalid type");														
							// fue bien, actualizo el valor (dic-26: también en las listas)
							if (Array.isArray(objpars[par.label]))
								valores[j] = valor;
							else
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
		} else if (par.optional == null || !par.optional) {
			// petición incorrecta, parámetro requerido
			throw new Error('The query template "' + qtemp.id + 
				'" requires query parameter "' + par.label + '"');
		}			
	}
}


module.exports = {
	validateApi,
	validateQuery
}
