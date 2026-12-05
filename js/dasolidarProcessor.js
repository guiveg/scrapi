const dlc = require('../data/dasolidarConfig.json');
const logger = require('./logger'); // para el logging
const mustache = require('mustache');
const geometry = require('./gridGeometry'); // celdas y bloques de cajas y polígonos

const rdlc = dlc.config.rasters.dasolidar_cyl; // referencia a la configuración de dasolidar

const ELEMENT_BINDING_CONFIGS = Object.freeze({
  // Celdas
  cellOfPoint:		["cell", "point"],
  cellsInBox:		["cell", "box"],
  cellsInPolygon: 	["cell", "polygon"],
  
  // Bloques
  blockOfPoint:		["block", "point"],
  blocksInBox:		["block", "box"],
  blocksInPolygon: 	["block", "polygon"]
});

async function answerQuery(endpoint, qel, pars, qinfo) {
	// inicializo objeto a responder	
	const data = {
		head: {
		   link: [ ],
		   vars: [ ]
		},
		results: {
		   distinct: false,
		   ordered: true,
		   bindings: [ ]
		}
	};
	// incluyo las variables
	for (const v of qel.variables)
		data.head.vars.push(v);
	
	// preparo consulta
	// substitute parameters with mustache	
	data.query = mustache.render(qel.template, pars);

	//console.log(qel);
	//console.log(pars);
	
	// inicialización del paginado (usado en algunas consultas)
	const limit = Math.min(pars.limit ?? 100, dlc.config.maxLimit);
	const offset = pars.offset ?? 0;
	
	//console.log("limit", limit, "offset", offset);
		
	// resuelvo cada plantilla de consultas
	// bindings de celdas y bloques
	const config = ELEMENT_BINDING_CONFIGS[qel.id];
	if (config) {
		const [cellblock, geotype] = config;
		const paginated = geotype !== "point";
		data.results.bindings = await getCellBlockBindings(
		    pars,
			cellblock,
			geotype,
			paginated ? limit : Number.MAX_SAFE_INTEGER,
			paginated ? offset : 0
		);
	}
	else if (qel.id === "grids") {
		// itero por cada grid
		for (const grid of dlc.config.grids) {
			const giri = mustache.render(rdlc.gridTemplate, { grid });
			// preparo el binding y guardo
			const binding = {
				grid: { type: "uri", value: giri }
			};
			data.results.bindings.push(binding);
		}
	}
	else if (qel.id === "variables") {
		// itero por cada variable
		for (const variable of dlc.config.vars) {
			const viri = mustache.render(rdlc.varTemplate, { variable });
			// preparo el binding y guardo
			const binding = {
				var: { type: "uri", value: viri }
			};
			data.results.bindings.push(binding);
		}
	}
	else if (qel.id === "rasters") {
		const gridrasters = gridVarRasterPars(pars, false);
		for (const grid in gridrasters) {
			for (const rel of gridrasters[grid]) {
				const binding = {
					raster: { type: "uri", value: rel.riri },
					grid: {	type: "uri", value: mustache.render(rdlc.gridTemplate, { grid }) },
					var: { type: "uri", value: mustache.render(rdlc.varTemplate, { variable: rel.variable }) }
				};
				data.results.bindings.push(binding);			
			}
		}
	} 
	
	// devuelvo data y el número de rasterReads (siempre 0 en este procesador)
	return { data, rasterReads: 0};
}

function getCellBlockBindings(pars, cellblock, geotype, limit, offset) {
	// dic-26: la geometría se resuelve en el CRS de la malla con gridGeometry
	// las coordenadas de la petición vienen en UTM (isUTM) o en WGS84
	const srcCRS = pars.isUTM? "EPSG:25830" : "EPSG:4326";
	
	// parseo el polígono una sola vez (lanza un error 400 si no es válido)
	const geo = geotype === "polygon"? geometry.parsePolygonWKT(pars.polygon) : null;
	
	// inicializo bindings y paginación	
	const bindings = [];
	let bindex = 0;	
	// preparo las claves
	const [keyr, keyc] = cellblock === "cell"? ["row", "column"]
		: ["blockRow", "blockColumn"];
		
	// itero por cada grid válido
	const valgrids = Object.keys(gridVarRasterPars(pars, true));
	for (const grid of valgrids) {
		const gconf = dlc.config.gridConfigs[grid];
		if (geotype === "point") {
			const [row, col] = geometry.rowColOfPoint(gconf, cellblock, pars.lng, pars.lat, srcCRS);
			// sólo guardo si resultado válido
			if (row != null && col != null)
				bindings.push(getCellBlockBinding(cellblock, { grid, [keyr]: row, [keyc]: col } ));
			continue;
		}
		
		// zona de la caja o del polígono (ya recortada a la extensión de la malla)
		const zone = geotype === "box"?
			geometry.boxZone(gconf, cellblock, pars, srcCRS)
			: geometry.polygonZone(gconf, cellblock, geo, srcCRS);
		
		// paginación: me salto de golpe los elementos anteriores al offset
		const skip = Math.min(zone.ncells, Math.max(0, offset - bindex));
		bindex += skip;
		for (const cell of geometry.zoneCells(zone, skip)) {
			bindings.push(getCellBlockBinding(cellblock, { grid, [keyr]: cell.row, [keyc]: cell.column } ));
			// si he llegado al límite, devuelvo lo que tenga
			if (bindings.length >= limit)
				return bindings;
			bindex++;
		}
	} // for grids
	
	return bindings;
}

function getCellBlockBinding(cellblock, objb) {
	const cellblocktemp = rdlc[cellblock + "Template"];
	return {
		[cellblock]: { type: "uri", value: mustache.render(cellblocktemp, objb) },
		grid: { type: "uri", value: mustache.render(rdlc.gridTemplate, objb) }	
	}
}

/* TODO: previo
function gridVarRasterPars(pars) {
	// inicialización regex rasters y variables
	const rre = new RegExp(dlc.model.Raster.regex);
	const vre = new RegExp(dlc.model.Variable.regex);

	// primero extraigo como arrays los rasters y variables de los parámetros
	let pariris = pars.raster == null ? [] : [].concat(pars.raster);
	let paviris = pars.var == null ? [] : [].concat(pars.var);
	// además, estas IRIs deben pasar los regex correspondientes
	// así nos aseguramos de que los parámetros pasados son buenos
	pariris = pariris.filter( riri => riri.match(rre) );
	paviris = paviris.filter( viri => viri.match(vre) );
	
	// NOTA: es muy diferente que pariris esté vacío porque el usuario no pasó rasters 
	// a que pasara rasters mal formateados 
	// lo mismo con variris
	
	// extraigo las variables viables (sin analizar los rasters)
	let varvals = Array.from(dlc.config.vars); // shallow copy
	if (pars.var) // limitado a las variables presentes
		varvals = varvals.filter( v => paviris.includes( mustache.render(rdlc.varTemplate, { variable: v }) ));
		
	// extraigo los grids viables (sin analizar los rasters)
	let gridvals = Array.from(dlc.config.grids); // shallow copy
	if (pars.grid)  // limitado al grid incluido
		gridvals = gridvals.filter( g => pars.grid === mustache.render(rdlc.gridTemplate, { grid: g }));
	
	// analizo ahora los rasters para limitar las variables y grids válidos
	if (pars.raster) {
		// no hay variables válidas si no están incluidas en los rasters pedidos
		varvals = varvals.filter( v => pariris.find( riri => riri.includes(`_${v}_`) 
			&& gridvals.find( g => riri.includes(`_${g}_`) )
		));		
		// no hay grids válidos si no están incluidas en los rasters pedidos	
		gridvals = gridvals.filter( g => pariris.find( riri => riri.includes(`_${g}_`) 
			&& varvals.find( v => riri.includes(`_${v}_`) )
		));
	}

	return [pariris, paviris, varvals, gridvals];
}*/

/**
 * Devuelve los rásteres compatibles agrupados por grid.
 *
 * {
 *   "10m": [
 *     { riri: "...Raster_cyl_10m_FWV", var: "FWV"},
 *     { riri: "...Raster_cyl_10m_G", var: "G" }
 *   ]
 * }
 */
function gridVarRasterPars(pars, onlyGrids) {
	const gridProvided = pars.grid != null;
	const varProvided = pars.var != null;

	// extraigo el grid solicitado
	const requestedGrid = gridProvided
		? regexValues(pars.grid, dlc.model.Grid.regex)?.[0]
		: null;
	// aparte de iri válida, grid debe existir en la config
	if (gridProvided && (requestedGrid == null || !dlc.config.grids.includes(requestedGrid)))
		return {};

	// si sólo se solicitan grids, devuelvo aquí el resultado
	if (onlyGrids) {
		if (requestedGrid != null)
			return { [requestedGrid]: {} };
		// no se indicó grid: devuelvo todos los grids disponibles
		return Object.fromEntries(
			Array.from(dlc.config.grids, grid => [grid, {}])
		);
	}
	
	// extraigo las variables solicitadas
	let requestedVars = null;
	if (varProvided) {
		requestedVars = new Set();
		for (const viri of toArray(pars.var)) {
			const variable = regexValues(viri, dlc.model.Variable.regex)?.[0];
			if (variable != null)
				requestedVars.add(variable);
		}
		// Se indicó pars.var, pero ninguna IRI era válida
		if (requestedVars.size === 0)
			return {};
	}

	// análisis de rasters
	const candidates = [];
	for (const grid of configValues(rdlc.grids)) {
		if (requestedGrid != null && grid !== requestedGrid)
			continue;
		for (const variable	of configValues(rdlc.vars)) {
			if (requestedVars != null && !requestedVars.has(variable))
				continue;
			candidates.push({
				riri: mustache.render( rdlc.rasterTemplate, { grid, variable }),
				grid, variable
			});
					
		}
	} // ya tengo los candidatos

	const result = {};
	const included = new Set();

	for (const raster of candidates) {
		// evito duplicados en pars.raster
		if (included.has(raster.riri))
			continue;
		included.add(raster.riri);

		// inicializo
		result[raster.grid] ??= [];
		// guardo
		result[raster.grid].push(raster);
	}

	return result;
}
/**
 * Ejecuta un regex y devuelve únicamente sus grupos de captura.
 */
function regexValues(value, regex) {
	if (typeof value !== "string")
		return null;
	const match = new RegExp(regex).exec(value);
	return match == null
		? null
		: match.slice(1);
}
/**
 * Resuelve una colección indicada por su clave en dlc.config.
 *
 * Ejemplo:
 *   configValues("grids") -> [...dlc.config.grids]
 */
function configValues(key) {
	return dlc.config[key] == null ? []	: Array.from(dlc.config[key]);
}
/**
 * Normaliza un parámetro opcional simple o múltiple.
 */
function toArray(value) {
	return value == null ? [] : Array.isArray(value) ? value : [value];
}

module.exports = {
	answerQuery
}