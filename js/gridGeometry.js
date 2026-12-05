const proj4 = require('proj4');
const wkt = require('wkt');

// GEOMETRÍA DE LAS MALLAS
// dic-26: módulo común para los procesadores (antes duplicado en cada uno)
// todos los cálculos se hacen en el CRS de la malla, así no hay que reproyectar cada celda


// EPSG:25830 (ETRS89 / UTM huso 30N)
// cargo aquí la definición para todo SCRAPI
proj4.defs("EPSG:25830","+proj=utm +zone=30 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs");

// margen numérico (en fracción de celda) para que los bordes de una caja sean inclusivos
const EPS = 1e-9;
// paso máximo entre vértices al densificar un polígono antes de reproyectarlo
// (en grados si el CRS de origen es geográfico, en metros si es proyectado)
const DENSIFY_STEP_GEO = 0.005; // unos 500 m
const DENSIFY_STEP_PROJ = 500;
// número máximo de vértices de un polígono (tras densificar)
const MAX_VERTICES = 200000;


// CRS

function isGeographic(crs) {
	return crs === "EPSG:4326";
}

function transform(srcCRS, dstCRS, x, y) {
	if (srcCRS === dstCRS)
		return [x, y];
	return proj4(srcCRS, dstCRS, [x, y]);
}


// CONTENEDORES (celdas o bloques)

// devuelve el tamaño y el número de filas y columnas de celdas o bloques de una malla
function containerGrid(gconf, cellblock) {
	if (cellblock === "cell") {
		return {
			sizeX: gconf.cell.sizeX,
			sizeY: gconf.cell.sizeY,
			columns: gconf.columns,
			rows: gconf.rows
		};
	}
	return {
		sizeX: gconf.block.columns * gconf.cell.sizeX,
		sizeY: gconf.block.rows * gconf.cell.sizeY,
		columns: Math.ceil(gconf.columns / gconf.block.columns),
		rows: Math.ceil(gconf.rows / gconf.block.rows)
	};
}

// fila y columna de la celda (o bloque) que contiene un punto
// devuelve [null, null] si el punto cae fuera de la malla
function rowColOfPoint(gconf, cellblock, x, y, srcCRS) {
	const [gx, gy] = transform(srcCRS, gconf.crs, x, y);
	const endX = gconf.origin.x + gconf.columns * gconf.cell.sizeX;
	const endY = gconf.origin.y - gconf.rows * gconf.cell.sizeY;
	if (!(gx >= gconf.origin.x && gx < endX && gy <= gconf.origin.y && gy > endY))
		return [null, null];
	const cg = containerGrid(gconf, cellblock);
	const row = clamp(Math.floor((gconf.origin.y - gy) / cg.sizeY), 0, cg.rows - 1);
	const col = clamp(Math.floor((gx - gconf.origin.x) / cg.sizeX), 0, cg.columns - 1);
	return [row, col];
}


// ZONAS
// una zona es el conjunto de celdas (o bloques) de una malla que caen en una caja o un polígono
// se guarda como una lista de tramos por filas { row, colini, colfin }, en orden de lectura
// criterio: una celda está en la zona si su centroide cae dentro
//           un bloque está en la zona si toca la caja o el polígono

// zona de una caja (west, south, east, north) expresada en srcCRS
function boxZone(gconf, cellblock, box, srcCRS) {
	// una caja en otro CRS no es un rectángulo en la malla: la trato como un polígono
	if (srcCRS !== gconf.crs) {
		const ring = [ [box.west, box.south], [box.east, box.south], [box.east, box.north],
			[box.west, box.north], [box.west, box.south] ];
		return polygonZone(gconf, cellblock, { type: "Polygon", coordinates: [ ring ] }, srcCRS);
	}
	if (!(box.west <= box.east && box.south <= box.north))
		return makeZone([]);

	const cg = containerGrid(gconf, cellblock);
	const ox = gconf.origin.x;
	const oy = gconf.origin.y;
	let rowini, rowfin, colini, colfin;
	if (cellblock === "cell") {
		// el centroide de la celda tiene que caer dentro de la caja (bordes incluidos)
		rowini = Math.ceil((oy - box.north) / cg.sizeY - 0.5 - EPS);
		rowfin = Math.floor((oy - box.south) / cg.sizeY - 0.5 + EPS);
		colini = Math.ceil((box.west - ox) / cg.sizeX - 0.5 - EPS);
		colfin = Math.floor((box.east - ox) / cg.sizeX - 0.5 + EPS);
	}
	else {
		// basta con que el bloque toque la caja
		rowini = Math.floor((oy - box.north) / cg.sizeY);
		rowfin = Math.floor((oy - box.south) / cg.sizeY);
		colini = Math.floor((box.west - ox) / cg.sizeX);
		colfin = Math.floor((box.east - ox) / cg.sizeX);
	}
	// recorto a la extensión de la malla (la caja puede salirse en parte)
	rowini = Math.max(rowini, 0);
	rowfin = Math.min(rowfin, cg.rows - 1);
	colini = Math.max(colini, 0);
	colfin = Math.min(colfin, cg.columns - 1);

	const runs = [];
	if (colini <= colfin) {
		for (let r = rowini; r <= rowfin; r++)
			runs.push({ row: r, colini, colfin });
	}
	return makeZone(runs);
}

// zona de un polígono (GeoJSON Polygon o MultiPolygon) expresado en srcCRS
function polygonZone(gconf, cellblock, geo, srcCRS) {
	// paso los anillos al CRS de la malla (densificando si hay cambio de CRS)
	const rings = [];
	let nvertices = 0;
	for (const polygon of polygonsOf(geo)) {
		for (const ring of polygon) {
			const pring = projectRing(ring, srcCRS, gconf.crs);
			nvertices += pring.length;
			if (nvertices > MAX_VERTICES)
				throw clientError(`The polygon is too complex (more than ${MAX_VERTICES} vertices after densification)`);
			rings.push(pring);
		}
	}
	// aristas y bbox del polígono en el CRS de la malla
	const edges = ringEdges(rings);
	if (edges.length === 0)
		return makeZone([]);
	const bbox = [Infinity, Infinity, -Infinity, -Infinity];
	for (const e of edges) {
		bbox[0] = Math.min(bbox[0], e.xmin);
		bbox[1] = Math.min(bbox[1], e.ymin);
		bbox[2] = Math.max(bbox[2], e.xmax);
		bbox[3] = Math.max(bbox[3], e.ymax);
	}
	return cellblock === "cell" ?
		makeZone(cellRuns(gconf, edges, bbox))
		: makeZone(blockRuns(gconf, edges, bbox));
}

// recorre las celdas de una zona en orden de lectura, saltándose las "skip" primeras
function* zoneCells(zone, skip = 0) {
	for (const run of zone.runs) {
		const n = run.colfin - run.colini + 1;
		if (skip >= n) {
			skip -= n;
			continue;
		}
		for (let c = run.colini + skip; c <= run.colfin; c++)
			yield { row: run.row, column: c };
		skip = 0;
	}
}

// parseo de un WKT con Polygon o MultiPolygon (errores 400 si no vale)
function parsePolygonWKT(wktstr) {
	const geo = typeof wktstr === "string"? wkt.parse(wktstr) : null;
	if (geo == null)
		throw clientError("The polygon in the parameters is not a valid WKT geometry");
	if (geo.type !== "Polygon" && geo.type !== "MultiPolygon")
		throw clientError("The geometry must be a Polygon or MultiPolygon");
	// compruebo que los anillos tengan sentido
	for (const polygon of polygonsOf(geo)) {
		for (const ring of polygon) {
			if (!Array.isArray(ring) || ring.length < 4 ||
					!ring.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])))
				throw clientError("The polygon in the parameters has an invalid ring");
		}
	}
	return geo;
}


// FUNCIONES INTERNAS

function makeZone(runs) {
	const zone = {
		runs,
		ncells: 0,
		// envolvente de la zona (null si está vacía)
		rowini: null, rowfin: null, colini: null, colfin: null
	};
	for (const run of runs) {
		zone.ncells += run.colfin - run.colini + 1;
		zone.rowini = zone.rowini == null? run.row : Math.min(zone.rowini, run.row);
		zone.rowfin = zone.rowfin == null? run.row : Math.max(zone.rowfin, run.row);
		zone.colini = zone.colini == null? run.colini : Math.min(zone.colini, run.colini);
		zone.colfin = zone.colfin == null? run.colfin : Math.max(zone.colfin, run.colfin);
	}
	return zone;
}

// tramos de celdas cuyo centroide cae dentro del polígono
// barrido por filas: en cada fila calculo dónde cortan las aristas la horizontal de los centroides
// (regla par-impar, así los huecos y los multipolígonos salen solos)
function cellRuns(gconf, edges, bbox) {
	const sx = gconf.cell.sizeX;
	const sy = gconf.cell.sizeY;
	const ox = gconf.origin.x;
	const oy = gconf.origin.y;
	const rowini = Math.max(0, Math.ceil((oy - bbox[3]) / sy - 0.5 - EPS));
	const rowfin = Math.min(gconf.rows - 1, Math.floor((oy - bbox[1]) / sy - 0.5 + EPS));

	// sólo cuentan las aristas no horizontales, ordenadas de arriba abajo
	const sorted = edges.filter(e => e.y1 !== e.y2).sort((a, b) => b.ymax - a.ymax);
	let next = 0;
	let active = [];

	const runs = [];
	for (let r = rowini; r <= rowfin; r++) {
		const yc = oy - (r + 0.5) * sy;
		// aristas activas: ymin <= yc < ymax (intervalo semiabierto para no contar dos veces los vértices)
		while (next < sorted.length && sorted[next].ymax > yc)
			active.push(sorted[next++]);
		active = active.filter(e => e.ymin <= yc);
		if (active.length === 0)
			continue;
		// cortes con la horizontal, de izquierda a derecha
		const xs = active.map(e => e.x1 + (yc - e.y1) * (e.x2 - e.x1) / (e.y2 - e.y1))
			.sort((a, b) => a - b);
		// cada par de cortes delimita un tramo interior
		let last = -1;
		for (let k = 0; k + 1 < xs.length; k += 2) {
			const colini = Math.max(0, last + 1, Math.ceil((xs[k] - ox) / sx - 0.5 - EPS));
			const colfin = Math.min(gconf.columns - 1, Math.floor((xs[k + 1] - ox) / sx - 0.5 + EPS));
			if (colini <= colfin) {
				runs.push({ row: r, colini, colfin });
				last = colfin;
			}
		}
	}
	return runs;
}

// tramos de bloques que tocan el polígono
// un bloque toca el polígono si alguna arista entra en él o si su centro está dentro del polígono
function blockRuns(gconf, edges, bbox) {
	const cg = containerGrid(gconf, "block");
	const ox = gconf.origin.x;
	const oy = gconf.origin.y;
	const rowini = Math.max(0, Math.floor((oy - bbox[3]) / cg.sizeY));
	const rowfin = Math.min(cg.rows - 1, Math.floor((oy - bbox[1]) / cg.sizeY));
	const colini = Math.max(0, Math.floor((bbox[0] - ox) / cg.sizeX));
	const colfin = Math.min(cg.columns - 1, Math.floor((bbox[2] - ox) / cg.sizeX));

	const runs = [];
	for (let br = rowini; br <= rowfin; br++) {
		const top = oy - br * cg.sizeY;
		const bottom = top - cg.sizeY;
		const yc = top - cg.sizeY / 2;
		// aristas que pasan por esta fila de bloques
		const rowEdges = edges.filter(e => e.ymax >= bottom && e.ymin <= top);
		if (rowEdges.length === 0)
			continue;
		// cortes con la horizontal de los centros (para saber si el centro está dentro)
		const xs = rowEdges.filter(e => e.y1 !== e.y2 && e.ymin <= yc && yc < e.ymax)
			.map(e => e.x1 + (yc - e.y1) * (e.x2 - e.x1) / (e.y2 - e.y1));
		for (let bc = colini; bc <= colfin; bc++) {
			const left = ox + bc * cg.sizeX;
			const right = left + cg.sizeX;
			const xc = left + cg.sizeX / 2;
			const centroDentro = xs.filter(x => x < xc).length % 2 === 1;
			if (centroDentro || rowEdges.some(e => e.xmax >= left && e.xmin <= right
					&& segmentTouchesRect(e, left, bottom, right, top))) {
				// amplío el tramo anterior si es contiguo
				const last = runs[runs.length - 1];
				if (last != null && last.row === br && last.colfin === bc - 1)
					last.colfin = bc;
				else
					runs.push({ row: br, colini: bc, colfin: bc });
			}
		}
	}
	return runs;
}

// recorte de Liang-Barsky: true si alguna parte del segmento cae dentro del rectángulo
function segmentTouchesRect(e, xmin, ymin, xmax, ymax) {
	const dx = e.x2 - e.x1;
	const dy = e.y2 - e.y1;
	const p = [ -dx, dx, -dy, dy ];
	const q = [ e.x1 - xmin, xmax - e.x1, e.y1 - ymin, ymax - e.y1 ];
	let t0 = 0;
	let t1 = 1;
	for (let i = 0; i < 4; i++) {
		if (p[i] === 0) {
			if (q[i] < 0)
				return false; // paralelo y fuera
		}
		else {
			const t = q[i] / p[i];
			if (p[i] < 0) {
				if (t > t1)
					return false;
				t0 = Math.max(t0, t);
			}
			else {
				if (t < t0)
					return false;
				t1 = Math.min(t1, t);
			}
		}
	}
	return true;
}

// lista de polígonos (cada uno una lista de anillos) de un Polygon o MultiPolygon
function polygonsOf(geo) {
	return geo.type === "Polygon"? [ geo.coordinates ] : geo.coordinates;
}

// paso un anillo de srcCRS a dstCRS, densificando las aristas
// (un segmento recto en un CRS no lo es en el otro)
function projectRing(ring, srcCRS, dstCRS) {
	if (srcCRS === dstCRS)
		return ring.map(p => [ p[0], p[1] ]);
	const step = isGeographic(srcCRS)? DENSIFY_STEP_GEO : DENSIFY_STEP_PROJ;
	const out = [];
	for (let i = 0; i < ring.length - 1; i++) {
		const [x1, y1] = ring[i];
		const [x2, y2] = ring[i + 1];
		const n = Math.max(1, Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) / step));
		if (out.length + n > MAX_VERTICES)
			throw clientError(`The polygon is too complex (more than ${MAX_VERTICES} vertices after densification)`);
		for (let k = 0; k < n; k++)
			out.push(proj4(srcCRS, dstCRS, [ x1 + (x2 - x1) * k / n, y1 + (y2 - y1) * k / n ]));
	}
	// cierro el anillo
	out.push(proj4(srcCRS, dstCRS, ring[ring.length - 1]));
	return out;
}

// aristas de un conjunto de anillos
function ringEdges(rings) {
	const edges = [];
	for (const ring of rings) {
		const n = ring.length;
		for (let i = 0; i < n; i++) {
			const [x1, y1] = ring[i];
			// por si el anillo no viniera cerrado
			const [x2, y2] = ring[(i + 1) % n];
			if (x1 === x2 && y1 === y2)
				continue;
			edges.push({
				x1, y1, x2, y2,
				xmin: Math.min(x1, x2), xmax: Math.max(x1, x2),
				ymin: Math.min(y1, y2), ymax: Math.max(y1, y2)
			});
		}
	}
	return edges;
}

function clamp(v, min, max) {
	return Math.max(min, Math.min(max, v));
}

function clientError(message) {
	const err = new Error(message);
	err.code = 400; // fallo del cliente
	return err;
}


module.exports = {
	isGeographic,
	transform,
	containerGrid,
	rowColOfPoint,
	boxZone,
	polygonZone,
	zoneCells,
	parsePolygonWKT,
	clientError
}
