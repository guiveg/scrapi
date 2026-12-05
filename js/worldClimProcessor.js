const wcc = require('../data/worldClimConfig.json');
const rasterManager = require('./rasterManager');
const mustache = require('mustache');
const logger = require('./logger');
const geometry = require('./gridGeometry'); // celdas y bloques de cajas y polígonos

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

// nov-26: NUEVO
// dic-26: la geometría se resuelve con gridGeometry (común a los procesadores)
async function getElementBindings(pars, gridraster, cellblock, geotype, limit, offset) {
	// parseo el polígono una sola vez (lanza un error 400 si no es válido)
	const geo = geotype === "polygon"? geometry.parsePolygonWKT(pars.polygon) : null;
	
	// inicializo bindings, bindex (paginación)	y rasterReads
	const bindings = [];
	let bindex = 0;
	let rasterReads = 0;
	
	// preparo las claves
	const [keyr, keyc] = cellblock === "cell"? ["row", "column"]
		: ["blockRow", "blockColumn"];
		
	// obtengo los rasters posibles agrupados por grid válidos
	const gridrasters = gridVarRasterPars(pars, gridraster);
	
	// itero por cada grid válido
	for (const grid in gridrasters) {
		// lote de rasters del grid y configuración de la malla
		const rasters = gridrasters[grid];
		const gconf = wcc.config.gridConfigs[grid];
		
		// zona de la consulta (ya recortada a la extensión de la malla)
		let zone;
		if (geotype === "point") {
			const [row, col] = geometry.rowColOfPoint(gconf, cellblock, pars.lng, pars.lat, "EPSG:4326");
			if (row == null || col == null)
				continue;
			zone = { runs: [ { row, colini: col, colfin: col } ], ncells: 1, 
				rowini: row, rowfin: row, colini: col, colfin: col };
		}
		else if (geotype === "box")
			zone = geometry.boxZone(gconf, cellblock, pars, "EPSG:4326");
		else
			zone = geometry.polygonZone(gconf, cellblock, geo, "EPSG:4326");
		
		// si no hay celdas, nada que hacer
		if (zone.ncells === 0)
			continue;
		
		// modo grid: un binding por celda o bloque
		if (gridraster === "grid") {
			// paginación: me salto de golpe los elementos anteriores al offset
			const skip = Math.min(zone.ncells, Math.max(0, offset - bindex));
			bindex += skip;
			for (const cell of geometry.zoneCells(zone, skip)) {
				bindings.push(getGridBinding( { grid, cellblock, [keyr]: cell.row, [keyc]: cell.column } ));
				// si he llegado al límite, devuelvo lo que tenga
				if (bindings.length >= limit)
					return [bindings, rasterReads];
				bindex++;
			}
			continue;
		}
		
		// modo raster: un binding por celda o bloque y raster
		if (gridraster === "raster") {
			if (rasters.length === 0)
				continue;
			// paginación: me salto de golpe las celdas completas anteriores al offset
			const skip = Math.min(zone.ncells, Math.floor(Math.max(0, offset - bindex) / rasters.length));
			bindex += skip * rasters.length;
			for (const cell of geometry.zoneCells(zone, skip)) {
				for (const rasterel of rasters) {
					// sólo guardo el binding pasado el offset
					if (bindex >= offset) {
						bindings.push( getRasterBinding( rasterel.rconf,
							{ grid, cellblock, [keyr]: cell.row, [keyc]: cell.column, riri: rasterel.riri, year: rasterel.year,
							variable: rasterel.variable, pixeltile: cellblock === "cell" ? "pixel" : "tile" }
						) );
						// si he llegado al límite, devuelvo lo que tenga
						if (bindings.length >= limit)
							return [bindings, rasterReads];
					}
					// incremento índice
					bindex++;
				}
			}
			continue;
		}
			
		//// CONSULTAS DE VALORES DEL RASTER (vals y avgvals)
		// la ventana a leer es la envolvente de la zona: limito su tamaño para no agotar la memoria
		const windowCells = (zone.rowfin - zone.rowini + 1) * (zone.colfin - zone.colini + 1);
		if (windowCells > wcc.config.maxWindowCells)
			throw geometry.clientError(`The area of the query is too large for grid ${grid}: ` +
				`${windowCells} cells (max. ${wcc.config.maxWindowCells}). Try a coarser grid or a smaller area`);
		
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
			// preparo la ventana y el path de cada mes
			const vrequest = { rowini: zone.rowini, colini: zone.colini, rowfin: zone.rowfin, colfin: zone.colfin };
			const pathOf = mes => mustache.render(rasterel.rconf.pathTemplate, { ...pathpars, month: mes });
			
			if (gridraster === "avgvals") {
				// meses que entran en esta página
				const mesesPagina = [];
				for (const mes of meses) {
					if (bindex++ < offset)
						continue;
					mesesPagina.push(mes);
					if (bindings.length + mesesPagina.length >= limit)
						break;
				}
				// dic-26: leo los meses en paralelo (el limitador de rasterManager regula la concurrencia)
				// y calculo cada media en cuanto llega su ventana, sin guardar las ventanas
				const medias = await Promise.all(mesesPagina.map(async mes => 
					averageWindow(await rasterManager.readWindow(pathOf(mes), vrequest), zone) ));
				rasterReads += mesesPagina.length;
				for (const [i, mes] of mesesPagina.entries()) {
					bindings.push( getValueBinding( rasterel.rconf,
						{ grid, variable: rasterel.variable, 
							val: medias[i].avg, datatype: medias[i].datatype, valout: "avgval", ncells: zone.ncells,
							riri: rasterel.riri, year: rasterel.year, month: mes }
					) );
				}
				// si he llegado al límite, devuelvo lo que tenga
				if (bindings.length >= limit)
					return [bindings, rasterReads];
				continue;
			}
			
			// "vals": itero sobre los meses
			for (const mes of meses) {				
				// compruebo si me puedo ahorrar la lectura
				if (bindex + zone.ncells <= offset) {
					bindex += zone.ncells;
					continue;				
				}
				
				// leo la ventana
				const vout = await rasterManager.readWindow(pathOf(mes), vrequest);					
				rasterReads++;
				
				// ajuste redondeo
				const ndecs = rasterManager.numDecimals(vout.scale);
				const isFloat = vout.datatype === "float32" || vout.datatype === "float64";
				const redondear = !isFloat && ndecs > 0;
				const datatype = isFloat? "http://www.w3.org/2001/XMLSchema#float" : ndecs === 0? 
					"http://www.w3.org/2001/XMLSchema#integer" : "http://www.w3.org/2001/XMLSchema#decimal";
				
				// me salto de golpe las celdas anteriores al offset
				const skip = Math.max(0, offset - bindex);
				bindex += skip;
				for (const cell of geometry.zoneCells(zone, skip)) {
					// recupero el valor
					const val = getPixelValue(vout, cell, redondear, ndecs);
					bindings.push( getValueBinding( rasterel.rconf,
						{ grid, variable: rasterel.variable, 
							val, datatype, valout: "value", 
							row: cell.row, column: cell.column, 
							riri: rasterel.riri, year: rasterel.year, month: mes }
					) );
					// si he llegado al límite, devuelvo lo que tenga
					if (bindings.length >= limit)
						return [bindings, rasterReads];
					// incremento índice
					bindex++;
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
// media de los valores de una ventana dentro de una zona (sin contar los nodata)
// dic-26: sumo los valores almacenados y aplico escala, offset y redondeo una sola vez al final
function averageWindow(vout, zone) {
	const isFloat = vout.datatype === "float32" || vout.datatype === "float64";
	const ndecs = rasterManager.numDecimals(vout.scale);
	let sum = 0;
	let n = 0;
	for (const run of zone.runs) {
		const base = vout.width * (run.row - vout.row) - vout.column;
		for (let c = run.colini; c <= run.colfin; c++) {
			const stored = vout.values[base + c];
			if (!rasterManager.isNoData(stored, vout.nodata)) {
				sum += stored;
				n++;
			}
		}
	}
	let avg = n === 0? null : (sum / n) * vout.scale + vout.offset;
	if (avg != null && !Number.isFinite(avg))
		avg = null;
	if (avg != null && !isFloat && ndecs > 0)
		avg = Number(avg.toFixed(ndecs));
	return {
		avg,
		datatype: isFloat? "http://www.w3.org/2001/XMLSchema#float" : "http://www.w3.org/2001/XMLSchema#decimal"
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