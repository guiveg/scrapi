const wcc = require('../data/worldClimConfig.json');
const sparqlClient = require('./sparqlClient');
const rasterManager = require('./rasterManager');
const mustache = require('mustache');
const logger = require('./logger'); // para el logging

const wkt = require('wkt');
const turf = require('@turf/turf');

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
	
	/* grid stats
	for (const grid of wcc.config.grids) {
		console.time(`${grid} rasterStats`);
		const path = mustache.render(wcc.model.Cell.template.elevation.pathTemplate,
					{ "grid" : grid } );
		console.log("path", path);
		const [ncells, nnodatacells, ndatacells] = await rasterManager.rasterStats(path);
		console.timeEnd(`${grid} rasterStats`);
		console.log(grid, "ncells", ncells, "nnodatacells", nnodatacells, "ndatacells", ndatacells);
	}*/

	//console.log(qel);
	//console.log(pars);
	
	// incluyo las variables
	for (const v of qel.variables)
		out.head.vars.push(v);
		
	// preparo consulta
	// substitute parameters with mustache	
	out.query = mustache.render(qel.template, pars);
	// preparo los prefijos
	out.query = sparqlClient.includePrefixes(out.query);
	
	// inicialización del paginado (usado en algunas consultas)
	const limit = pars.limit? pars.limit> wcc.config.maxlimit? wcc.config.maxlimit : pars.limit : 100;
	const offset = pars.offset? pars.offset : 0;
	
	//console.log("limit", limit, "offset", offset);
		
	// resuelvo cada plantilla de consultas
	if (qel.id === "cellofpoint" || qel.id === "cellofpointGEO")
		out.results.bindings = getCellBindings(pars, "point");
	else if (qel.id === "cellsinbox" || qel.id === "cellsinboxGEO")
		out.results.bindings = getCellBindings(pars, "box", limit, offset);
	else if (qel.id === "cellsinpolygonGEO")
		out.results.bindings = getCellBindings(pars, "polygon", limit, offset);
	else if (qel.id === "pixelsofapoint" || qel.id === "pixelsofapointGEO")
		[out.results.bindings, rasterReads] = await getPixelBindings(pars, "point", Number.MAX_SAFE_INTEGER, 0);
	else if (qel.id === "pixelsinbox" || qel.id === "pixelsinboxGEO")
		[out.results.bindings, rasterReads] = await getPixelBindings(pars, "box", limit, offset);
	else if (qel.id === "pixelsinpolygonGEO")
		[out.results.bindings, rasterReads] = await getPixelBindings(pars, "polygon", limit, offset);
	else if (qel.id === "grids") {
		// itero por cada grid
		for (const grid of wcc.config.grids) {
			const giri = `http://climate.gsic.uva.es/data/Grid_${grid}`;
			// preparo el binding y guardo
			const binding = {
				"grid" : {  "type" : "uri", "value" : giri	}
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
				"var" : { "type" : "uri", "value" : viri }
			};
			out.results.bindings.push(binding);
		}
	}
	else if (qel.id === "rasters") {
		// extraigo las variables y grid válidos
		const [pariris, paviris, varvals, gridvals] = gridVarRasterPars(pars);

		//console.log("paviris", paviris);		
		//console.log("varvals: ", varvals);
		//console.log("gridvals: ", gridvals);
		
		// meto aquí las tuplas válidas
		const rasters = [];
	
		// rasters climáticos
		if ((pars.isClimate && !pars.isWeather) || (!pars.isClimate && !pars.isWeather)) {
			for (const crel of wcc.config.climateRasters) {
				// filtro por year si es necesario
				if (!pars.year || (crel.startYear <= pars.year && crel.endYear >= pars.year)) {
					// grids válidos					
					const gvals = gridvals.filter(grid => wcc.config[crel.grids].includes(grid));
					// variables válidas
					const vvals = varvals.filter(vari => wcc.config[crel.vars].includes(vari));	
					// guardo la combinación de tuplas en rasters
					gvals.map( grid => vvals.map( variable => {
						rasters.push([
							mustache.render(crel.iri, { "grid" : grid, "variable" : variable }),
							`http://climate.gsic.uva.es/data/Grid_${grid}`,
							`http://climate.gsic.uva.es/data/Variable_${variable}`
						]);
					}));
				}
			}
		}
		
		// rasters metereológicos
		if ((!pars.isClimate && pars.isWeather) || (!pars.isClimate && !pars.isWeather)) {
			for (const wrel of wcc.config.weatherRasters) {
				// years válidos
				const years = Array.from({ length: wrel.endYear - wrel.startYear + 1 }, (_, i) => wrel.startYear + i);
				const vyears = !pars.year? years : years.includes(pars.year)? [pars.year] : [];
				// grids válidos					
				const gvals = gridvals.filter(grid => wcc.config[wrel.grids].includes(grid));
				// variables válidas
				const vvals = varvals.filter(vari => wcc.config[wrel.vars].includes(vari));
				// guardo la combinación de tuplas en rasters
				gvals.map( grid => vvals.map( variable => vyears.map( year => {
					rasters.push([
						mustache.render(wrel.iri, { "grid" : grid, "variable" : variable, "year" : year }),
						`http://climate.gsic.uva.es/data/Grid_${grid}`,
						`http://climate.gsic.uva.es/data/Variable_${variable}`
					]);
				})))
			}
		}
		
		// preparo los bindings y guardo
		for (const tupla of rasters) {
			const binding = {
				"raster" : { "type" : "uri", "value" : tupla[0]	},
				"grid" : { "type" : "uri",	"value" : tupla[1] },
				"var" : {"type" : "uri", "value" : tupla[2]	}
			};
			out.results.bindings.push(binding);	
		}
	} 
	return [rasterReads, out];
}

function getRowCol(lat, lng, grid) {
	if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
		const gel = wcc.config.gridConfigs[grid];
		const col = Math.min( gel.columns - 1, Math.floor( (180 + lng) / gel.cellWidth ) );
		const row = Math.min( gel.rows - 1, Math.floor( (90 - lat) / gel.cellHeight ) );
		return [row, col];
	}
	else
		return [null, null];
}

function getCentroid(row, col, grid) {
	const gel = wcc.config.gridConfigs[grid];
	const latcent = 90 - (row + 0.5) * gel.cellWidth;
	const lngcent = -180 + (col + 0.5) * gel.cellHeight;
	return [lngcent, latcent];
}

function getCellBindings(pars, type, limit, offset) {
	// inicializo bindings y paginación	
	let bindings = [];
	let bcount = 0;
	let bindex = -1;
	
	// itero por cada grid
	for (const grid of wcc.config.grids) {
		const giri = `http://climate.gsic.uva.es/data/Grid_${grid}`;
		// el parámetro grid es opcional
		if (!pars.grid || pars.grid === giri) {
			if (type === "point") {
				// obtengo la fila y columna
				const [row, col] = getRowCol(pars.lat, pars.lng, grid);				
				// sólo guardo si resultado válido
				if (col)
					bindings.push(getCellBinding(grid, row, col));
			}
			else {				
				// declaro vars
				let rowini, colini, rowfin, colfin, geo;
				// extraigo valores para cada caso
				if (type === "box") {
					// obtengo la columna y fila de los dos extremos
					[rowini, colini] = getRowCol(pars.north, pars.west, grid);
					[rowfin, colfin] = getRowCol(pars.south, pars.east, grid);
					
					// sólo sigo si las coordenadas tienen sentido
					if (colini && colfin) {
						// ajuste para que el centroide ini caiga dentro
						const [cinilng, cinilat] = getCentroid(rowini, colini, grid);
						if (pars.north < cinilat)
							rowini++;
						if (pars.west > cinilng)
							colini++;					
						// ajuste para que el centroide fin caiga dentro
						const [cfinlng, cfinlat] = getCentroid(rowfin, colfin, grid);
						if (pars.south > cfinlat)
							rowfin--;
						if (pars.east < cfinlng)
							colfin--;
					}				
				}  // box: ya tengo ajustadas rowini, colini, rowfin, colfin
				else if (type === "polygon") {
					// extraigo el wkt de la geometría y la paso a GeoJSON
					geo = wkt.parse(pars.polygon);
					if (geo == null) { // fallo del parseo 
						const err = new Error("The polygon in the parameters is not a valid WKT geometry");
						err.code = 400; // fallo del cliente
						throw err;
					}
					// extraigo el bbox del polígono
					// BBox bbox extent in [minX, minY, maxX, maxY] order
					const bbox = turf.bbox(geo);
					// obtengo la columna y fila de los dos extremos		
					[rowini, colini] = getRowCol(bbox[3], bbox[0], grid);
					[rowfin, colfin] = getRowCol(bbox[1], bbox[2], grid);
				}
				
				//console.log("colini", colini, "rowini", rowini);
				//console.log("colfin", colfin, "rowfin", rowfin);
				
				// itero sobre el bbox si cumple condiciones
				if (colini && colfin && colini <= colfin && rowini <= rowfin) {
					for (let r = rowini; r <= rowfin; r++) {
						for (let c = colini; c <= colfin; c++) {
							// comprobación polygon
							if (type === "polygon") {
								const cent = getCentroid(r, c, grid);
								if (!turf.booleanPointInPolygon(cent, geo))
									continue; // no está dentro, siguiente elemento
							}
							// incremento índice
							bindex++;
							// sólo guardo el binding pasado el offset
							if (bindex >= offset) {
								bindings.push(getCellBinding(grid, r, c));
								// binding guardado
								bcount++;
								// si he llegado al límite, devuelvo lo que tenga
								if (bcount >= limit)
									return bindings;
							}
						}
					}
				} // if bbox
			} 
		}
	}
	return bindings;
}
function getCellBinding(grid, row, col) {
	return {
		"cell" : { "type" : "uri", "value" : `http://climate.gsic.uva.es/data/Cell_${grid}_r${row}c${col}` },
		"grid" : { "type" : "uri", "value" : `http://climate.gsic.uva.es/data/Grid_${grid}` }	
	}
}


async function getPixelBindings(pars, type, limit, offset) {
	// inicializo bindings y paginación	
	let bindings = [];
	let rasterReads = 0;
	let bcount = 0;
	let bindex = -1;
	
	// proceso los parámetros para los píxeles
	const [pariris, paviris, varvals, gridvals] = gridVarRasterPars(pars);

	//console.log("pariris", pariris);
	//console.log("paviris", paviris);		
	//console.log("varvals: ", varvals);
	//console.log("gridvals: ", gridvals);
	
	// meto aquí las tuplas válidas
	const pixels = [];
	
	// itero por cada grid válido
	gridvalsLoop: for (const grid of gridvals) {
		const giri = `http://climate.gsic.uva.es/data/Grid_${grid}`;	
		// declaro vars
		let rowini, colini, rowfin, colfin, geo;
		
		// extraigo valores para cada caso
		if (type === "point") {
			[rowini, colini] = getRowCol(pars.lat, pars.lng, grid);
			rowfin = rowini;
			colfin = colini;
		}
		else if (type === "box") {
			// obtengo la columna y fila de los dos extremos
			[rowini, colini] = getRowCol(pars.north, pars.west, grid);
			[rowfin, colfin] = getRowCol(pars.south, pars.east, grid);
			
			// sólo sigo si las coordenadas tienen sentido
			if (colini && colfin) {
				// ajuste para que el centroide ini caiga dentro
				const [cinilng, cinilat] = getCentroid(rowini, colini, grid);
				if (pars.north < cinilat)
					rowini++;
				if (pars.west > cinilng)
					colini++;					
				// ajuste para que el centroide fin caiga dentro
				const [cfinlng, cfinlat] = getCentroid(rowfin, colfin, grid);
				if (pars.south > cfinlat)
					rowfin--;
				if (pars.east < cfinlng)
					colfin--;
			}				
		}  // box: ya tengo ajustadas rowini, colini, rowfin, colfin
		else if (type === "polygon") {
			// extraigo el wkt de la geometría y la paso a GeoJSON
			geo = wkt.parse(pars.polygon);
			if (geo == null) { // fallo del parseo 
				const err = new Error("The polygon in the parameters is not a valid WKT geometry");
				err.code = 400; // fallo del cliente
				throw err;
			}
			// extraigo el bbox del polígono
			// BBox bbox extent in [minX, minY, maxX, maxY] order
			const bbox = turf.bbox(geo);
			// obtengo la columna y fila de los dos extremos		
			[rowini, colini] = getRowCol(bbox[3], bbox[0], grid);
			[rowfin, colfin] = getRowCol(bbox[1], bbox[2], grid);
		}
		
		//console.log("colini", colini, "rowini", rowini);
		//console.log("colfin", colfin, "rowfin", rowfin);
		
		// itero sobre el bbox si cumple condiciones
		if (colini && colfin && colini <= colfin && rowini <= rowfin) {
			// compruebo si existen los rasters correspondientes y leo en tal caso
			const rows = [];
			const cols = [];			
			for (let r = rowini; r <= rowfin; r++) {
				for (let c = colini; c <= colfin; c++) {
					rows.push(r);
					cols.push(c);
				}
			}
			let cpixels = [];
			let wpixels = [];
			
			//console.log(rows);
			//console.log(cols);
		
			// lectura rasters climáticos
			if ((pars.isClimate && !pars.isWeather) || (!pars.isClimate && !pars.isWeather)) {
				for (const crel of wcc.config.climateRasters) {
					// variables válidas
					const vvals = varvals.filter(vari => wcc.config[crel.vars].includes(vari));
					// compruebo que encaje todo
					if ( (!pars.year || (crel.startYear <= pars.year && crel.endYear >= pars.year))
							&& wcc.config[crel.grids].includes(grid)
							&& vvals.length > 0) {
						// leo del ráster climático
						const path = mustache.render(crel.pathCheckTemplate, { "grid" : grid } );
						cpixels = await rasterManager.getPixels(path, rows, cols);
						rasterReads++;
						//console.log("cpixels: ")
						//console.log(cpixels);
					}
				}
			}
							
			// lectura rasters metereológicos
			if ((!pars.isClimate && pars.isWeather) || (!pars.isClimate && !pars.isWeather)) {
				for (const wrel of wcc.config.weatherRasters) {
					// years válidos
					const years = Array.from({ length: wrel.endYear - wrel.startYear + 1 }, (_, i) => wrel.startYear + i);
					const vyears = !pars.year? years : years.includes(pars.year)? [pars.year] : [];
					// variables válidas
					const vvals = varvals.filter(vari => wcc.config[wrel.vars].includes(vari));
					// compruebo que encaje todo
					if ( vyears.length > 0 && vvals.length > 0 && wcc.config[wrel.grids].includes(grid) ) {
						// leo del ráster metereológico
						const path = mustache.render(wrel.pathCheckTemplate, { "grid" : grid } );
						wpixels = await rasterManager.getPixels(path, rows, cols);
						rasterReads++;						
						//console.log("wpixels: ")
						//console.log(wpixels);
					}
				}
			}
			
			// itero sobre las celdas			
			for (let r = rowini; r <= rowfin; r++) {
				for (let c = colini; c <= colfin; c++) {
					// comprobación polygon
					if (type === "polygon") {
						const cent = getCentroid(r, c, grid);
						if (!turf.booleanPointInPolygon(cent, geo))
							continue; // no está dentro, siguiente elemento
					}
					
					// iri de la celda				
					const ciri = `http://climate.gsic.uva.es/data/Cell_${grid}_${r}_${c}`;
					
					// cálculo el índice para el píxel
					const ind = (r - rowini) * (1 + colfin - colini) + (c - colini);
					//console.log("ind: " + ind);
					//console.log(" - cpixel: " + cpixels[ind]);
					//console.log(" - wpixel: " + wpixels[ind]);
					//console.log(" - bcount: " + bcount);
					
					// píxeles climáticos
					if ((pars.isClimate && !pars.isWeather) || (!pars.isClimate && !pars.isWeather)) {
						for (const crel of wcc.config.climateRasters) {
							// variables válidas
							const vvals = varvals.filter(vari => wcc.config[crel.vars].includes(vari));
							// compruebo que encaje todo
							if ( (!pars.year || (crel.startYear <= pars.year && crel.endYear >= pars.year))
									&& wcc.config[crel.grids].includes(grid)
									&& vvals.length > 0
									&& cpixels[ind] != null) {
								// itero sobre las variables válidas
								for (const variable of vvals) {
									const viri = `http://climate.gsic.uva.es/data/Variable_${variable}`;
									const riri = mustache.render(crel.iri, { "grid" : grid, "variable" : variable });
									const piri = mustache.render(crel.pixelIri, 
										{ "grid" : grid, "variable" : variable, "row" : r, "column" : c });
									// tengo en cuenta si pide un raster o una variable concretos
									if ( (!pars.raster || pariris.includes(riri)) 
											&& (!pars.var || paviris.includes(viri)) ) {
										// incremento índice
										bindex++;
										// sólo guardo el binding pasado el offset
										if (bindex >= offset) {
											pixels.push( [ piri, riri, viri, ciri, giri ] );
											// binding guardado
											bcount++;
											// si he llegado al límite retorno
											if (bcount >= limit)
												break gridvalsLoop;
										}
									}
								}
							}
						}
					}					
					
					// píxeles metereológicos
					if ((!pars.isClimate && pars.isWeather) || (!pars.isClimate && !pars.isWeather)) {
						for (const wrel of wcc.config.weatherRasters) {
							// years válidos
							const years = Array.from({ length: wrel.endYear - wrel.startYear + 1 }, (_, i) => wrel.startYear + i);
							const vyears = !pars.year? years : years.includes(pars.year)? [pars.year] : [];
							// variables válidas
							const vvals = varvals.filter(vari => wcc.config[wrel.vars].includes(vari));
							// compruebo que encaje todo
							if ( vyears.length > 0 && vvals.length > 0 
									&& wcc.config[wrel.grids].includes(grid)
									&& wpixels[ind] != null) {							
								// itero sobre las variables válidas
								for (const variable of vvals) {
									const viri = `http://climate.gsic.uva.es/data/Variable_${variable}`;
									// itero sobre los años
									for (const year of vyears) {									
										const riri = mustache.render(wrel.iri, { "grid" : grid, "variable" : variable, "year" : year });
										const piri = mustache.render(wrel.pixelIri, 
											{ "grid" : grid, "variable" : variable, "row" : r, "column" : c, "year" : year });
										// tengo en cuenta si pide un raster o una variable concretos
										if ( (!pars.raster || pariris.includes(riri)) 
												&& (!pars.var || paviris.includes(viri)) ) {													
											// incremento índice
											bindex++;
											// sólo guardo el binding pasado el offset
											if (bindex >= offset) {
												pixels.push( [ piri, riri, viri, ciri, giri ] );
												// binding guardado
												bcount++;
												// si he llegado al límite retorno
												if (bcount >= limit)
													break gridvalsLoop;
											}
										}		
									}									
								}
							}
						}
					} // píxeles metereológicos
				}
			} // loop celdas		
		} // cumple condiciones
	} // gridvalsLoop
	
	// preparo los bindings y guardo								
	for (const tupla of pixels) {
		const binding = {
			"pixel" : { "type" : "uri", "value" : tupla[0]	},
			"raster" : { "type" : "uri",	"value" : tupla[1] },
			"var" : {"type" : "uri", "value" : tupla[2]	},
			"cell" : { "type" : "uri",	"value" : tupla[3] },
			"grid" : {"type" : "uri", "value" : tupla[4] }
		};
		bindings.push(binding);	
	}
	
	// devuelvo el resultado
	return [bindings, rasterReads];
}

function gridVarRasterPars(pars) {
	// inicialización regex rasters y variables
	const rre = new RegExp(wcc.model.Raster.regex);
	const vre = new RegExp(wcc.model.Variable.regex);

	// primero extraigo como arrays los rasters y variables de los parámetros
	let pariris = pars.raster? Array.isArray(pars.raster)? pars.raster : [ pars.raster ] : [];
	let paviris = pars.var? Array.isArray(pars.var)? pars.var : [ pars.var ] : [];
	// además, estas IRIs deben pasar los regex correspondientes
	// así nos aseguramos de que los parámetros pasados son buenos
	pariris = pariris.filter( riri => riri.match(rre) );
	paviris = paviris.filter( viri => viri.match(vre) );
	
	// NOTA: es muy diferente que pariris esté vacío porque el usuario no pasó rasters 
	// a que pasara rasters mal formateados 
	// lo mismo con variris
	
	// limito los pariris por isClimate
	if (pars.isClimate) 
		pariris = pariris.filter( riri => wcc.config.climateRasters.some(crel => riri.endsWith("_c" + crel.startYear + "-" + crel.endYear)) );
	
	// limito los pariris por isWeather
	if (pars.isWeather) {
		const sy = wcc.config.weatherRasters[0].startYear;
		const ey = wcc.config.weatherRasters[0].endYear;
		const years = Array.from({ length: ey - sy + 1 }, (_, i) => sy + i);
		pariris = pariris.filter( riri => years.some( year => riri.endsWith("_w"+year) ) );
	}
	
	// limito los pariris por el year
	if (pars.raster && pars.year) {
		const patronesFinales = [];
		// rasters metereológicos
		patronesFinales.push("_w"+pars.year); 
		 // rasters climáticos
		for (const crel of wcc.config.climateRasters) { 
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
}

module.exports = {
	answerQuery
}