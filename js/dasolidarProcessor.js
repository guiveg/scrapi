const dlc = require('../data/dasolidarConfig.json');
const logger = require('./logger'); // para el logging
const mustache = require('mustache');
const proj4 = require('proj4');
const wkt = require('wkt');
const turf = require('@turf/turf');

// EPSG:25830
// cargo la definición para poder hacer conversiones
proj4.defs("EPSG:25830","+proj=utm +zone=30 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs");	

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
					var: { type: "uri", value: mustache.render(rdlc.gridTemplate, { variable: rel.variable }) }
				};
				data.results.bindings.push(binding);			
			}
		}
	} 
	
	// devuelvo data y el número de rasterReads (siempre 0 en este procesador)
	return { data, rasterReads: 0};
}

function getRowCol(coordX, coordY, isUTM, grid, cellblock) {
	// si no es UTM es WGS84 y hay que transformar
	const [easting, northing] = isUTM? [coordX, coordY] :
		proj4('EPSG:4326', 'EPSG:25830', [coordX, coordY]);
		
	//console.log("getRowCol: [ " + coordX + ", " + coordY + " ] "+grid+" "+cellblock);
	//console.log("[easting, northing]: [ " + easting + ", " + northing + " ]");
			
	// referencia a la configuración del grid
	const gconf = dlc.config.gridConfigs[grid];
	const endX = gconf.origin.x + gconf.columns * gconf.cell.sizeX;
	const endY = gconf.origin.y - gconf.rows * gconf.cell.sizeY;
	// compruebo si estoy en el rango
	if (easting >= gconf.origin.x && easting < endX
			&& northing <= gconf.origin.y && northing > endY) {
		// ajusto tamaño contenedor según si es celda o bloque
		const sizeX = cellblock === "cell"? gconf.cell.sizeX : gconf.block.columns * gconf.cell.sizeX;
		const sizeY = cellblock === "cell"? gconf.cell.sizeY : gconf.block.rows * gconf.cell.sizeY;
		//console.log("[sizeX, sizeY]: [ " + sizeX + ", " + sizeY + " ]");
		//console.log("[row, col]: [ " + Math.floor( (gconf.origin.y - northing) / sizeY ) + ", " + Math.floor( (easting - gconf.origin.x) / sizeX ) + " ]");		
		const numCellBlockCol = cellblock === "cell"? gconf.columns : Math.ceil( gconf.columns / gconf.block.columns );
		const numCellBlockRow = cellblock === "cell"? gconf.rows : Math.ceil( gconf.rows / gconf.block.rows );
		const col = Math.max(0, Math.min( numCellBlockCol - 1, Math.floor( (easting - gconf.origin.x) / sizeX ) ) );
		const row = Math.max(0, Math.min( numCellBlockRow - 1, Math.floor( (gconf.origin.y - northing) / sizeY ) ) );
		return [row, col];
	}
	else
		return [null, null];
}

function getCentroid(row, col, grid, cellblock, toWG84) {
	const gconf = dlc.config.gridConfigs[grid];
	const sizeX = cellblock === "cell"? gconf.cell.sizeX : gconf.block.columns * gconf.cell.sizeX;
	const sizeY = cellblock === "cell"? gconf.cell.sizeY : gconf.block.rows * gconf.cell.sizeY;
	const centX = gconf.origin.x + (col + 0.5) * sizeX;
	const centY = gconf.origin.y - (row + 0.5) * sizeY;
	//console.log("grid: " + grid + " - cellblock: "+ cellblock + " - row: " + row + " col: " + col);
	//console.log("sizeX: " + sizeX + " sizeY: " + sizeY);
	//console.log("originX: " + gconf.origin.x + " originY: " + gconf.origin.y);
	//console.log("CENTROID - easting: " + easting + " northing: " + northing);
	if (toWG84) // convierto a WGS84 si me lo piden
		return proj4( 'EPSG:25830', 'EPSG:4326', [centX, centY]);
	return [centX, centY];
}

function getCellBlockBbox(row, col, grid, cellblock, toWG84) {
	const gconf = dlc.config.gridConfigs[grid];
	const sizeX = cellblock === "cell"? gconf.cell.sizeX : gconf.block.columns * gconf.cell.sizeX;
	const sizeY = cellblock === "cell"? gconf.cell.sizeY : gconf.block.rows * gconf.cell.sizeY;
	let iniX = gconf.origin.x + col * sizeX;
	let iniY = gconf.origin.y - row * sizeY;
	let finX = gconf.origin.x + (col + 1) * sizeX;
	let finY = gconf.origin.y - (row + 1) * sizeY;
	
	// convierto a WGS84 si me lo piden
	if (toWG84) { 
		[iniX, iniY] = proj4( 'EPSG:25830', 'EPSG:4326', [iniX, iniY]);
		[finX, finY] = proj4( 'EPSG:25830', 'EPSG:4326', [finX, finY]);
	}
	
	// el formato de salida es [minX, minY, maxX, maxY] order	
	return [iniX, finY, finX, iniY];
}

function getCellBlockBindings(pars, cellblock, geotype, limit, offset) {	
	// inicializo geo para el caso del polígono
	let geo = null;
	if (geotype === "polygon") {	
		// extraigo el wkt de la geometría y la paso a GeoJSON
		geo = wkt.parse(pars.polygon);
		// detecto fallo del parseo
		if (geo == null) {
			const err = new Error("The polygon in the parameters is not a valid WKT geometry");
			err.code = 400; // fallo del cliente
			throw err;
		}
		// sólo se aceptan Polygon y MultiPolygon
		if (geo.type !== "Polygon" && geo.type !== "MultiPolygon") {
			const err = new Error("The geometry must be a Polygon or MultiPolygon");
			err.code = 400;
			throw err;
		}
		// si isUTM es true hay que reproyectar
		if (pars.isUTM) {
			const project = ([x, y]) =>	proj4("EPSG:25830", "EPSG:4326", [x, y]);
			if (geo.type === "Polygon") {
				geo.coordinates = geo.coordinates.map(
					ring => ring.map(project)
				);
			}
			else { // MultiPolygon
				geo.coordinates = geo.coordinates.map(
					polygon => polygon.map(
						ring => ring.map(project)
					)
				);
			}
		}
		
		//console.log(geo.coordinates);
		
		/* esta prueba ilustra que los resultados no son exactamente iguales si se usa un bounding box
		// o un polígono igual al bounding box
		// esto se debe al reproyectar las coordenadas UTM (de este grid) a WGS84
		// hay que recordar que Turf se basa en WGS84
		console.log("prueba POLYGON((-4 41, -3 41, -3 42, -4 42,-4 41))");
		const piniwgs84 = [-4, 42];		
		const pendwgs84 = [-3, 41];
		const piniutm = proj4( 'EPSG:4326', 'EPSG:25830', piniwgs84);		
		const pendutm = proj4( 'EPSG:4326', 'EPSG:25830', pendwgs84);
		console.log("piniwgs84: " + piniwgs84);
		console.log("piniutm: " + piniutm);
		console.log("pendwgs84: " + pendwgs84);
		console.log("pendutm: " + pendutm);
		console.log("geo: " + geo);
		const celdasConflictivas = [ // col  - row
			//[0, 0],
			//[2737, 2199],
			[1593, 873], // ¿por qué?
			[1582, 873],
			[1582, 874],
			[1583, 874],
			[2100, 1570],
			[2099, 1570],
			[2099, 1569]
		];
		for (const celda of celdasConflictivas) {
			const pcwgs84 = getCentroid(celda[1], celda[0], "160m", "cell", true);
			const pcutm = getCentroid(celda[1], celda[0], "160m", "cell", false);
			const pturfIncluded = turf.booleanPointInPolygon(pcwgs84, geo);
			const bboxIncluded = pcutm[0] > piniutm[0] && pcutm[1] < piniutm[1] && pcutm[0] < pendutm[0] && pcutm[1] > pendutm[1];
			console.log(" -> evaluando celda " + celda);
			console.log("pcwgs84: " + pcwgs84);
			console.log("pcutm: " + pcutm);
			console.log("pturfIncluded: " + pturfIncluded);
			console.log("bboxIncluded: " + bboxIncluded);
		}*/
	}
	
	// inicializo bindings y paginación	
	const bindings = [];
	let bindex = 0;	
	// preparo las claves
	const [keyr, keyc] = cellblock === "cell"? ["row", "column"]
		: ["blockRow", "blockColumn"];
		
	// itero por cada grid válido
	const valgrids = Object.keys(gridVarRasterPars(pars, true));
	for (const grid of valgrids) {
		if (geotype === "point") {
			const [row, col] = getRowCol(pars.lng, pars.lat, pars.isUTM, grid, cellblock);
			// sólo guardo si resultado válido
			if (row != null && col != null)
				bindings.push(getCellBlockBinding(cellblock, { grid, [keyr]: row, [keyc]: col } ));
		} // if point
		else {
			// declaro variables
			let rowini, colini, rowfin, colfin;
			// extraigo valores para cada caso
			if (geotype === "box") {
				// obtengo la columna y fila de los dos extremos
				[rowini, colini] = getRowCol(pars.west, pars.north, pars.isUTM, grid, cellblock);
				[rowfin, colfin] = getRowCol(pars.east, pars.south, pars.isUTM, grid, cellblock);
			
				// en modo celda me aseguro de que el centroide cae dentro
				// en modo bloque no hago esta comprobación, me basta con que toque
				if (cellblock === "cell" &
						rowini != null && colini != null && rowfin != null && colfin != null) {
					// ajuste para que el centroide ini caiga dentro del box del usuario
					// NOTA: importante que los parámetros y el centroide estén en las mismas unidades
					const [ciniX, ciniY] = getCentroid(rowini, colini, grid, cellblock, !pars.isUTM);
					//console.log(ciniX, ciniY);
					//console.log(pars.west, pars.north);	
					if (pars.north < ciniY)
						rowini++;
					if (pars.west > ciniX)
						colini++;
					// ajuste para que el centroide fin caiga dentro del box del usuario
					const [cfinX, cfinY] = getCentroid(rowfin, colfin, grid, cellblock, !pars.isUTM);
					if (pars.south > cfinY)
						rowfin--;
					if (pars.east < cfinX)
						colfin--;
				}
				//console.log("TOTAL BINDINGS: " + (rowfin - rowini + 1) * (colfin - colini + 1) );
				
			}  // box: ya tengo ajustadas rowini, colini, rowfin, colfin
			else if (geotype === "polygon") {
				// extraigo el bbox del polígono
				// BBox bbox extent in [minX, minY, maxX, maxY] order
				// NOTA: turf siempre trabaja con GeoJSON
				const bbox = turf.bbox(geo);
				// obtengo la columna y fila de los dos extremos (en GeoJSON)
				[rowini, colini] = getRowCol(bbox[0], bbox[3], false, grid, cellblock);
				[rowfin, colfin] = getRowCol(bbox[2], bbox[1], false, grid, cellblock);
			}
			
			//console.log("grid: ", grid, " cellblock: ", cellblock); // 
			//console.log("colini", colini, "rowini", rowini); // 
			//console.log("colfin", colfin, "rowfin", rowfin); // 
				
			// sólo itero sobre el bbox si cumple condiciones
			if (rowini == null || colini == null || rowfin == null || colfin == null || 
					colini > colfin || rowini > rowfin)
				continue;
			
			// itero sobre el bbox para guardar los bindings
			for (let r = rowini; r <= rowfin; r++) {
				for (let c = colini; c <= colfin; c++) {
					// comprobación polygon
					if (geotype === "polygon") {
						if (cellblock === "cell") {
							// en modo celda compruebo que el centroide caiga dentro del polígono
							const cent = getCentroid(r, c, grid, cellblock, true); // con coordenadas WGS84
							const turfIncludes = turf.booleanPointInPolygon(cent, geo);					
							//console.log("r: " + r + " - c:" + c + " - dentro: "+pturfIncluded);
							if (!turfIncludes)
								continue; // no está dentro, siguiente elemento
						}
						else if (cellblock === "block") {
							// en modo bloque la comprobación es que éste se interseque con el polígono
							const bbbox = getCellBlockBbox(r, c, grid, cellblock, true); // con coordenadas WGS84
							const bpoly = turf.bboxPolygon(bbbox);			
							const turfIntersects = turf.booleanIntersects(bpoly, geo);
							if (!turfIntersects)
								continue; // no interseca, siguiente elemento
						}
					}
					// sólo guardo el binding pasado el offset
					if (bindex >= offset) {
						bindings.push(getCellBlockBinding(cellblock, { grid, [keyr]: r, [keyc]: c } ));
						// si he llegado al límite, devuelvo lo que tenga
						if (bindings.length >= limit)
							return bindings;
					}
					// incremento índice
					bindex++;
				}
			}	
		} // else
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