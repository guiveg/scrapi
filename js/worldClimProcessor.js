const wcc = require('../data/worldClimConfig.json');
const rasterManager = require('./rasterManager');
const mustache = require('mustache');
const logger = require('./logger');
const wkt = require('wkt');
const turf = require('@turf/turf');

const ELEMENT_BINDING_CONFIGS = Object.freeze({
  // Celdas
  cellofpoint:                ["grid", "cell", "point"],
  cellofpointGEO:             ["grid", "cell", "point"],
  cellsinbox:                 ["grid", "cell", "box"],
  cellsinboxGEO:              ["grid", "cell", "box"],
  cellsinpolygonGEO:          ["grid", "cell", "polygon"],

  // Bloques
  blockofpoint:               ["grid", "block", "point"],
  blocksinbox:                ["grid", "block", "box"],
  blocksinpolygon:            ["grid", "block", "polygon"],

  // Píxeles
  pixelsofapoint:             ["raster", "cell", "point"],
  pixelsofapointGEO:          ["raster", "cell", "point"],
  pixelsinbox:                ["raster", "cell", "box"],
  pixelsinboxGEO:             ["raster", "cell", "box"],
  pixelsinpolygonGEO:         ["raster", "cell", "polygon"],

  // Teselas
  tilesofapoint:              ["raster", "block", "point"],
  tilesinbox:                 ["raster", "block", "box"],
  tilesinpolygon:             ["raster", "block", "polygon"],

  // Valores
  pixelvaluesofapoint:        ["vals", "cell", "point"],
  pixelvaluesinbox:           ["vals", "cell", "box"],
  pixelvaluesinpolygonGEO:    ["vals", "cell", "polygon"],
  avgpixelvaluesinbox:        ["avgvals", "cell", "box"],
  avgpixelvaluesinpolygonGEO: ["avgvals", "cell", "polygon"]
});

async function answerQuery(endpoint, qel, pars, qinfo) {
	// inicializo objeto a responder	
	const out = {
	   "head": {
		   "link": [ ],
		   "vars": [ ]
		},
		"results": {
		   "distinct": false,
		   "ordered": true,
		   "bindings": [ ]
		}
	};
	// inicializo lecturas de rasters
	let rasterReads = 0;
	
	//console.log(qel);
	//console.log(pars);
	
	// incluyo las variables
	for (const v of qel.variables)
		out.head.vars.push(v);
	
	// preparo consulta
	// substitute parameters with mustache	
	out.query = mustache.render(qel.template, pars);
	
	// inicialización del paginado (usado en algunas consultas)
	const limit = Math.min(pars.limit ?? 100, wcc.config.maxLimit);
	const offset = pars.offset ?? 0;
	
	//console.log("limit", limit, "offset", offset);
		
	// resuelvo cada plantilla de consultas
	// bindings de cells, blocks, pixels, tiles, pixelvalues y avgpixelvalues
	const config = ELEMENT_BINDING_CONFIGS[qel.id];
	if (config) {
		const [gridraster, cellblock, geotype] = config;
		const paginated = geotype !== "point";
		[out.results.bindings, rasterReads] = await getElementBindings(
		    pars,
			gridraster,
			cellblock,
			geotype,
			paginated ? limit : Number.MAX_SAFE_INTEGER,
			paginated ? offset : 0
		);
	}
	// listados de grids, variables y rasters
	else if (qel.id === "grids") {
		// itero por cada grid
		for (const grid of wcc.config.grids) {
			const giri = `http://climate.gsic.uva.es/data/Grid_${grid}`;
			// preparo el binding y guardo
			const binding = {
				grid: { type: "uri", value: giri }
			};
			out.results.bindings.push(binding);
		}
	}
	else if (qel.id === "variables") {
		// itero por cada variable
		for (const vari of wcc.config.vars) {
			const viri = `http://climate.gsic.uva.es/data/Variable_${vari}`;
			// preparo el binding y guardo
			const binding = {
				var: { type: "uri", value: viri }
			};
			out.results.bindings.push(binding);
		}
	}
	else if (qel.id === "rasters") {
		const gridrasters = gridVarRasterPars(pars);
		for (const grid in gridrasters) {
			for (const rel of gridrasters[grid]) {
				const binding = {
					raster: { type: "uri", value: rel.riri },
					grid: {	type: "uri", value: `http://climate.gsic.uva.es/data/Grid_${grid}` },
					var: { type: "uri",	value: `http://climate.gsic.uva.es/data/Variable_${rel.variable}` }
				};
				out.results.bindings.push(binding);			
			}
		}
	}
	
	return { data: out, rasterReads };
}

function getRowCol(lng, lat, grid, cellblock) {
	// referencia a la configuración del grid
	const gconf = wcc.config.gridConfigs[grid];
	const endX = gconf.origin.x + gconf.columns * gconf.cell.sizeX;
	const endY = gconf.origin.y - gconf.rows * gconf.cell.sizeY;
	// compruebo si estoy en el rango
	if (lng >= gconf.origin.x && lng < endX
			&& lat <= gconf.origin.y && lat > endY) {
		// ajusto tamaño contenedor según si es celda o bloque
		const sizeX = cellblock === "cell"? gconf.cell.sizeX : gconf.block.columns * gconf.cell.sizeX;
		const sizeY = cellblock === "cell"? gconf.cell.sizeY : gconf.block.rows * gconf.cell.sizeY;
		//console.log("[sizeX, sizeY]: [ " + sizeX + ", " + sizeY + " ]");
		//console.log("[row, col]: [ " + Math.floor( (gconf.origin.y - northing) / sizeY ) + ", " + Math.floor( (easting - gconf.origin.x) / sizeX ) + " ]");		
		const numCellBlockCol = cellblock === "cell"? gconf.columns : Math.ceil( gconf.columns / gconf.block.columns );
		const numCellBlockRow = cellblock === "cell"? gconf.rows : Math.ceil( gconf.rows / gconf.block.rows );
		const col = Math.max(0, Math.min( numCellBlockCol - 1, Math.floor( (lng - gconf.origin.x) / sizeX ) ) );
		const row = Math.max(0, Math.min( numCellBlockRow - 1, Math.floor( (gconf.origin.y - lat) / sizeY ) ) );
		return [row, col];
	}
	else
		return [null, null];
}

// sólo voy a usarlo con celdas
function getCentroid(row, col, grid, cellblock) {
	const gconf = wcc.config.gridConfigs[grid];
	const sizeX = cellblock === "cell"? gconf.cell.sizeX : gconf.block.columns * gconf.cell.sizeX;
	const sizeY = cellblock === "cell"? gconf.cell.sizeY : gconf.block.rows * gconf.cell.sizeY;
	const centX = gconf.origin.x + (col + 0.5) * sizeX;
	const centY = gconf.origin.y - (row + 0.5) * sizeY;
	return [centX, centY];
}

// sólo voy a usarlo con bloques para el caso polígono
function getCellBlockBbox(row, col, grid, cellblock) {
	const gconf = wcc.config.gridConfigs[grid];
	const sizeX = cellblock === "cell"? gconf.cell.sizeX : gconf.block.columns * gconf.cell.sizeX;
	const sizeY = cellblock === "cell"? gconf.cell.sizeY : gconf.block.rows * gconf.cell.sizeY;
	let iniX = gconf.origin.x + col * sizeX;
	let iniY = gconf.origin.y - row * sizeY;
	let finX = gconf.origin.x + (col + 1) * sizeX;
	let finY = gconf.origin.y - (row + 1) * sizeY;
	
	// el formato de salida es [minX, minY, maxX, maxY] order	
	return [iniX, finY, finX, iniY];
}

// nov-26: NUEVO
async function getElementBindings(pars, gridraster, cellblock, geotype, limit, offset) {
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
	}
	
	// inicializo bindings, bindex (paginación)	y rasterReads
	const bindings = [];
	let bindex = 0;
	let rasterReads = 0;
	
	//console.log("limit", limit, "offset", offset);
	
	// preparo las claves
	const [keyr, keyc] = cellblock === "cell"? ["row", "column"]
		: ["blockRow", "blockColumn"];
		
	// obtengo los rasters posibles agrupados por grid válidos
	const gridrasters = gridVarRasterPars(pars, gridraster);
	
	// itero por cada grid válido
	for (const grid in gridrasters) {
		// lote de rasters del grid
		const rasters = gridrasters[grid];
		
		// declaro vars
		let rowini, colini, rowfin, colfin;
		
		// extraigo valores para cada caso
		if (geotype === "point") {
			[rowini, colini] = getRowCol(pars.lng, pars.lat, grid, cellblock);
			rowfin = rowini;
			colfin = colini;
		}
		else if (geotype === "box") {
			// obtengo la columna y fila de los dos extremos
			[rowini, colini] = getRowCol(pars.west, pars.north, grid, cellblock);
			[rowfin, colfin] = getRowCol(pars.east, pars.south, grid, cellblock);
			// en modo celda me aseguro de que el centroide cae dentro
			// en modo bloque no hago esta comprobación, me basta con que toque
			if (cellblock === "cell" &&
					rowini != null && colini != null && rowfin != null && colfin != null) {
				// ajuste para que el centroide ini caiga dentro del box del usuario
				const [ciniX, ciniY] = getCentroid(rowini, colini, grid, cellblock);
				//console.log(ciniX, ciniY);
				//console.log(pars.west, pars.north);	
				if (pars.north < ciniY)
					rowini++;
				if (pars.west > ciniX)
					colini++;
				// ajuste para que el centroide fin caiga dentro del box del usuario
				const [cfinX, cfinY] = getCentroid(rowfin, colfin, grid, cellblock);
				if (pars.south > cfinY)
					rowfin--;
				if (pars.east < cfinX)
					colfin--;
			}		
		}  // box: ya tengo ajustadas rowini, colini, rowfin, colfin
		else if (geotype === "polygon") {
			// extraigo el bbox del polígono
			// BBox bbox extent in [minX, minY, maxX, maxY] order
			// NOTA: turf siempre trabaja con GeoJSON
			const bbox = turf.bbox(geo);
			// obtengo la columna y fila de los dos extremos (en GeoJSON)
			[rowini, colini] = getRowCol(bbox[0], bbox[3], grid, cellblock);
			[rowfin, colfin] = getRowCol(bbox[2], bbox[1], grid, cellblock);
		}
		
		// sólo itero sobre el bbox si cumple condiciones
		if (rowini == null || colini == null || rowfin == null || colfin == null || 
				colini > colfin || rowini > rowfin)
			continue;
		
		// para los casos vals y avgvals
		const cells = [];
		
		// itero sobre el bbox para guardar los bindings
		// o para obtener las celdas del caso con valores
		for (let r = rowini; r <= rowfin; r++) {
			for (let c = colini; c <= colfin; c++) {
				// comprobación polygon
				if (geotype === "polygon") {
					if (cellblock === "cell") {
						// en modo celda compruebo que el centroide caiga dentro del polígono
						const cent = getCentroid(r, c, grid, cellblock);
						const turfIncludes = turf.booleanPointInPolygon(cent, geo);					
						//console.log("r: " + r + " - c:" + c + " - dentro: "+pturfIncluded);
						if (!turfIncludes)
							continue; // no está dentro, siguiente elemento
					}
					else if (cellblock === "block") {
						// en modo bloque la comprobación es que éste se interseque con el polígono
						const bbbox = getCellBlockBbox(r, c, grid, cellblock); // con coordenadas WGS84
						const bpoly = turf.bboxPolygon(bbbox);			
						const turfIntersects = turf.booleanIntersects(bpoly, geo);
						if (!turfIntersects)
							continue; // no interseca, siguiente elemento
					}
				}
				
				// caso vals y avgvals
				if (gridraster === "vals" || gridraster === "avgvals") {
					cells.push( { row: r, column: c } );
					continue;
				}
			
				// voy con los bindings	 de los otros casos
								
				if (gridraster === "grid") { // modo grid
					// sólo guardo el binding pasado el offset
					if (bindex >= offset) {
						bindings.push(getGridBinding( { grid, cellblock, [keyr]: r, [keyc]: c } ));
						// si he llegado al límite, devuelvo lo que tenga
						if (bindings.length >= limit)
							return [bindings, rasterReads];
					}
					// incremento índice
					bindex++;
				}
				else if (gridraster === "raster") { // modo raster
					for (const rasterel of rasters) {
						// sólo guardo el binding pasado el offset
						if (bindex >= offset) {
							bindings.push( getRasterBinding( rasterel.rconf,
								{ grid, cellblock, [keyr]: r, [keyc]: c, riri: rasterel.riri, year: rasterel.year,
								variable: rasterel.variable, pixeltile: cellblock === "cell"? "pixel" : "tile" }
							) );
							// si he llegado al límite, devuelvo lo que tenga
							if (bindings.length >= limit)
								return [bindings, rasterReads];
						}
						// incremento índice
						bindex++;
					}
				}
			}
		}
		
		// si no hay celdas, nada que hacer
		if (cells.length === 0)
			continue;
			
		//// CONSULTAS DE VALORES DEL RASTER
		if (gridraster === "vals" || gridraster === "avgvals") {
			// obtengo cuántos bindings por raster-mes
			const nbindings = gridraster === "vals"? cells.length : 1;
			
			// itero por los rasters del grid
			for (const rasterel of rasters) {
				// analizo la variable para extraer los meses
				const varConfig = wcc.config.varConfigs[rasterel.variable];
				if (!varConfig)
					throw new Error(`Missing variable configuration for ${rasterel.variable}`);
				const meses = varConfig.yearVar? [ "00" ] : wcc.config.months;				
				// preparo pathpars para las posibles lecturas del raster
				const pathpars = { grid: grid };
				if (rasterel.type === "climate")
					pathpars.varConfig = varConfig;
				else {
					pathpars.variable = rasterel.variable;
					pathpars.year = rasterel.year;
					pathpars.decade = wcc.config.decades.find(dec => dec.start <= rasterel.year && dec.end >= rasterel.year);				
				}				
				// itero sobre los meses
				for (const mes of meses) {				
					// compruebo si me puedo ahorrar la lectura
					const nextBindex = bindex + nbindings;
					if (nextBindex <= offset) {
						bindex += nbindings;
						continue;				
					}
					
					// extraigo el path
					pathpars.month = mes;					
					const path = mustache.render(rasterel.rconf.pathTemplate, pathpars);
					// leo la ventana
					const vrequest = { rowini, colini, rowfin, colfin };
					const vout = await rasterManager.readWindow(path, vrequest);					
					rasterReads++;
					
					// ajuste redondeo
					const ndecs = rasterManager.numDecimals(vout.scale);
					const dataType = String(vout.dataType).toLowerCase();
					const isFloat = dataType === "float32" || dataType === "float64";
					const redondear = !isFloat && ndecs > 0;
					const datatype = isFloat? "http://www.w3.org/2001/XMLSchema#float" : ndecs === 0? 
						"http://www.w3.org/2001/XMLSchema#integer" : "http://www.w3.org/2001/XMLSchema#decimal";
					const avgDatatype = isFloat? "http://www.w3.org/2001/XMLSchema#float" : "http://www.w3.org/2001/XMLSchema#decimal";
					
					// inicializo contadores para caso "avgvals"
					let sum = 0;
					let valreads = 0;
					
					for (const cell of cells) {
						// recupero el valor
						const val = getPixelValue(vout, cell, redondear, ndecs);
						if (gridraster === "vals") {
							// sólo guardo el binding pasado el offset
							if (bindex >= offset) {
								bindings.push( getValueBinding( rasterel.rconf,
									{ grid, variable: rasterel.variable, 
										val, datatype, valout: "value", 
										row: cell.row, column: cell.column, 
										riri: rasterel.riri, year: rasterel.year, month: mes }
								) );
								// si he llegado al límite, devuelvo lo que tenga
								if (bindings.length >= limit)
									return [bindings, rasterReads];
							}
							// incremento índice
							bindex++;
						}
						else { // "avgvals"
							// acumulo si no es null
							if (val != null) {
								sum += val;
								valreads++;
							}
						}
					}
					// binding para "avgvals"					
					if (gridraster === "avgvals") {
						// sólo guardo el binding pasado el offset
						if (bindex >= offset) {
							// preparo el promedio
							let avg = valreads === 0? null : sum / valreads;
							if (avg != null && redondear)
								avg = Number(avg.toFixed(ndecs));						
							bindings.push( getValueBinding( rasterel.rconf,
								{ grid, variable: rasterel.variable, 
									val: avg, datatype: avgDatatype, valout: "avgval", ncells: cells.length,
									riri: rasterel.riri, year: rasterel.year, month: mes }
							) );
							// si he llegado al límite, devuelvo lo que tenga
							if (bindings.length >= limit)
								return [bindings, rasterReads];
						}
						// incremento índice
						bindex++;					
					}
				}
			}		
		}
		
	} // for grids

	return [bindings, rasterReads];
}
function getGridBinding(objb) {
	const gconf = wcc.config.gridConfigs[objb.grid];
	const cellblocktemp = gconf[objb.cellblock + "Template"];
	return {
		[objb.cellblock] : { "type" : "uri", "value" : mustache.render(cellblocktemp, objb) },
		"grid" : { "type" : "uri", "value" : `http://climate.gsic.uva.es/data/Grid_${objb.grid}` }	
	}
}
function getRasterBinding(rconf, objb) {
	const pixeltiletemp = rconf[objb.pixeltile + "Template"];
	const cellblocktemp = rconf[objb.cellblock + "Template"];
	return {
		[objb.pixeltile] : { "type" : "uri", "value" : mustache.render(pixeltiletemp, objb) },
		"raster" : { "type" : "uri", "value" : objb.riri },
		"var" : {"type" : "uri", "value" : mustache.render(rconf.varTemplate, objb) },
		[objb.cellblock] : { "type" : "uri", "value" : mustache.render(cellblocktemp, objb) },
		"grid" : {"type" : "uri", "value" : mustache.render(rconf.gridTemplate, objb) }
	}
}
function getValueBinding(rconf, objb) {
	return {
		...( objb.val != null && 
			{ [objb.valout]: { type: "literal", datatype: objb.datatype, value: String(objb.val) } } ),
		...( objb.month != null && objb.month !== "00" && 
			{ month: { type: "literal", datatype: "http://www.w3.org/2001/XMLSchema#gMonth", value: `--${objb.month}` } } ),
		...( objb.ncells != null && 
			{ ncells: { type: "literal", datatype: "http://www.w3.org/2001/XMLSchema#integer", value: String(objb.ncells) } } ),
		...( objb.ncells == null && 
			{ pixel: { type: "uri", value: mustache.render(rconf.pixelTemplate, objb) } } ),
		raster: { type: "uri", value: objb.riri },
		var: { type: "uri", value: mustache.render(rconf.varTemplate, objb) },
		...( objb.ncells == null && 
			{ cell : { type: "uri", value: mustache.render(rconf.cellTemplate, objb) } } ),
		grid : { type: "uri", value: mustache.render(rconf.gridTemplate, objb) }
	};
}
function getPixelValue(vout, cell, redondear, ndecs) {
	const ind = vout.width * (cell.row - vout.row) + cell.column - vout.column;
	const storedValue = vout.values[ind];
	if (rasterManager.isNoData(storedValue, vout.nodata))
		return null;
	const physicalValue = storedValue * vout.scale + vout.offset;
	// Evitamos devolver Infinity o NaN si el raster
	// estuviese dañado o tuviese metadatos inválidos
	if (Number.isFinite(physicalValue)) {
		// aplicamos el redondeo si hace falta
		return redondear? Number(physicalValue.toFixed(ndecs)) : physicalValue;
	}
	return null;
}


/* TODO: versión anterior

function gridVarRasterPars(pars) {
	// inicialización regex rasters y variables
	const rre = new RegExp(wcc.model.Raster.regex);
	const vre = new RegExp(wcc.model.Variable.regex);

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
	
	// limito los pariris por isClimate
	if (pars.isClimate) 
		pariris = pariris.filter( riri => Object.values(wcc.config.climateRasters).some(crel => riri.endsWith("_c" + crel.startYear + "-" + crel.endYear)) );
	
	// limito los pariris por isWeather
	if (pars.isWeather) {
		const sy = wcc.config.weatherRasters.startYear;
		const ey = wcc.config.weatherRasters.endYear;
		const years = Array.from({ length: ey - sy + 1 }, (_, i) => sy + i);
		pariris = pariris.filter( riri => years.some( year => riri.endsWith("_w"+year) ) );
	}
	
	// limito los pariris por el year
	if (pars.raster && pars.year) {
		const patronesFinales = [];
		// rasters metereológicos
		patronesFinales.push("_w"+pars.year); 
		 // rasters climáticos
		for (const key in wcc.config.climateRasters) { 
			const crel = wcc.config.climateRasters[key];
			if (crel.startYear <= pars.year && crel.endYear >= pars.year)
				patronesFinales.push("_c" + crel.startYear + "-" + crel.endYear);
		}
		// sólo pasan el filtro los pariris que cumplan algún patrón
		pariris = pariris.filter( riri => patronesFinales.some(ptf => riri.endsWith(ptf)) );
	}
	
	// extraigo las variables viables (sin analizar los rasters)
	let varvals = Array.from(wcc.config.vars); // shallow copy
	if (pars.var) // limitado a las variables presentes
		varvals = varvals.filter( v => paviris.includes(`http://climate.gsic.uva.es/data/Variable_${v}`));
		
	// extraigo los grids viables (sin analizar los rasters)
	let gridvals = Array.from(wcc.config.grids); // shallow copy
	if (pars.grid)  // limitado al grid incluido
		gridvals = gridvals.filter( g => pars.grid === `http://climate.gsic.uva.es/data/Grid_${g}`);
	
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
 *     { riri: "..._w2020", var: "tmax", year: 2020 },
 *     { riri: "..._c1961-1990", var: "prec" }
 *   ]
 * }
 */
function gridVarRasterPars(pars, gridraster) {
	// isClimate e isWeather son  excluyentes
	if (pars.isClimate === true && pars.isWeather === true)
		return {};

	const rasterProvided = pars.raster != null;
	const gridProvided = pars.grid != null;
	const varProvided = pars.var != null;

	// extraigo el grid solicitado
	const requestedGrid = gridProvided
		? regexValues(pars.grid, wcc.model.Grid.regex)?.[0]
		: null;
	// aparte de iri válida, grid debe existir en la config
	if (gridProvided && (requestedGrid == null || !wcc.config.grids.includes(requestedGrid)))
		return {};

	// si sólo se solicitan grids, devuelvo aquí el resultado
	if (gridraster === "grid") {
		if (requestedGrid != null)
			return { [requestedGrid]: {} };
		// no se indicó grid: devuelvo todos los grids disponibles
		return Object.fromEntries(
			Array.from(wcc.config.grids, grid => [grid, {}])
		);
	}
	
	// extraigo las variables solicitadas
	let requestedVars = null;
	if (varProvided) {
		requestedVars = new Set();
		for (const viri of toArray(pars.var)) {
			const variable = regexValues(viri, wcc.model.Variable.regex)?.[0];
			if (variable != null)
				requestedVars.add(variable);
		}
		// Se indicó pars.var, pero ninguna IRI era válida
		if (requestedVars.size === 0)
			return {};
	}

	// análisis de rasters
	const candidates = [];
	if (rasterProvided) {
		// si el usuario indicó rásteres, valido y descompongo sus IRIs
		for (const riri of toArray(pars.raster)) {
			const values = regexValues(riri, wcc.model.Raster.regex);
			if (values == null)
				continue;
			// extraigo las variables del regex
			const [	grid, variable,	climateStart, climateEnd, weatherYear ] = values;
			// valido al candidato
			if (requestedGrid != null && grid !== requestedGrid	)
				continue;
			if (requestedVars != null && !requestedVars.has(variable))
				continue;
			// localizo la configuración del raster y valido
			const rconf = weatherYear != null?  wcc.config.weatherRasters
				: wcc.config.climateRasters[`CR_${climateStart}-${climateEnd}`];
			if (rconf == null)
				continue;
			if (!configValues(rconf.grids).includes(grid) || !configValues(rconf.vars).includes(variable))
				continue
			if (pars.year != null && (rconf.startYear > pars.year || rconf.endYear < pars.year))
				continue;				
			if (weatherYear != null) { // raster meteorológico
				if (pars.isClimate === true)
					continue;
				// valido el weatherYear
				if (pars.year != null && pars.year !== Number(weatherYear))
					continue;
				// guardo candidato
				candidates.push( { riri, grid, variable, type: "weather",
					year: Number(weatherYear), rconf });
			}
			else  { // raster climático
				if (pars.isWeather === true)
					continue;			
				// guardo candidato
				candidates.push( { riri, grid, variable, type: "climate", rconf });
			}
		}
	}
	else { // usuario no ha indicado rasters
		// genero todos los climáticos compatibles con los demás parámetros
		if (!pars.isWeather) {
			for (const craster of Object.values(wcc.config.climateRasters)) {
				if (pars.year != null && (pars.year < craster.startYear || pars.year > craster.endYear))
					continue;
				for (const grid of configValues(craster.grids)) {
					if (requestedGrid != null && grid !== requestedGrid	)
						continue;
					for (const variable	of configValues(craster.vars)) {
						if (requestedVars != null && !requestedVars.has(variable))
							continue;
						candidates.push({
							riri: mustache.render( craster.rasterTemplate, { grid, variable } ),
							grid, variable,	type: "climate", rconf: craster
						});
					}
				}
			}
		}

		// genero los meteorológicos compatibles
		if (!pars.isClimate) {
			const wraster = wcc.config.weatherRasters;
			const years = pars.year != null
				? (pars.year >= wraster.startYear && pars.year <= wraster.endYear ? [pars.year]	: [] )
				: Array.from( {	length:	wraster.endYear - wraster.startYear +	1 },
					(_, index) => wraster.startYear + index	);
			for (const grid of configValues(wraster.grids)) {
				if (requestedGrid != null && grid !== requestedGrid)
					continue;
				for (const variable	of configValues(wraster.vars)) {
					if (requestedVars != null && !requestedVars.has(variable))
						continue;
					for (const year of years) {
						candidates.push({
							riri: mustache.render( wraster.rasterTemplate, { grid, variable, year }),
							grid, variable,	type: "weather", year, rconf: wraster
						});
					}
				}
			}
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
 * Resuelve una colección indicada por su clave en wcc.config.
 *
 * Ejemplo:
 *   configValues("wgrids") -> [...wcc.config.wgrids]
 */
function configValues(key) {
	return wcc.config[key] == null ? []	: Array.from(wcc.config[key]);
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