// tests de la geometría de las mallas: se comparan las zonas con un recorrido completo de referencia
// (celda a celda, comprobando el centroide con turf, como hacía la versión anterior)
// ejecutar con: npm test

const test = require('node:test');
const assert = require('node:assert');
const proj4 = require('proj4');
const turf = require('@turf/turf');
const geometry = require('../js/gridGeometry');
const dlc = require('../data/dasolidarConfig.json');
const wcc = require('../data/worldClimConfig.json');

const g160 = dlc.config.gridConfigs['160m'];
const g10 = dlc.config.gridConfigs['10m'];
const w10 = wcc.config.gridConfigs['10m'];
const toWGS84 = (x, y) => proj4('EPSG:25830', 'EPSG:4326', [x, y]);

// celdas de referencia: recorro un rango de filas y columnas y compruebo cada centroide
function referenceCells(gconf, inside, [rowini, rowfin, colini, colfin]) {
	const cells = new Set();
	for (let r = Math.max(0, rowini); r <= Math.min(gconf.rows - 1, rowfin); r++) {
		for (let c = Math.max(0, colini); c <= Math.min(gconf.columns - 1, colfin); c++) {
			const x = gconf.origin.x + (c + 0.5) * gconf.cell.sizeX;
			const y = gconf.origin.y - (r + 0.5) * gconf.cell.sizeY;
			if (inside(x, y))
				cells.add(`${r}_${c}`);
		}
	}
	return cells;
}

// comparo una zona con la referencia
function assertSameCells(zone, reference) {
	const cells = new Set();
	for (const cell of geometry.zoneCells(zone))
		cells.add(`${cell.row}_${cell.column}`);
	assert.strictEqual(zone.ncells, cells.size, 'celdas repetidas en la zona');
	const missed = [...reference].filter(k => !cells.has(k));
	const extra = [...cells].filter(k => !reference.has(k));
	assert.deepStrictEqual({ missed: missed.length, extra: extra.length }, { missed: 0, extra: 0 });
}

const allRows = gconf => [0, gconf.rows - 1, 0, gconf.columns - 1];

// rango de filas y columnas (con margen) que cubre una caja geográfica en una malla UTM
function rangeOfGeoBox(gconf, box) {
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (let i = 0; i <= 50; i++) {
		for (let j = 0; j <= 50; j++) {
			const [x, y] = proj4('EPSG:4326', 'EPSG:25830',
				[box.west + (box.east - box.west) * i / 50, box.south + (box.north - box.south) * j / 50]);
			minX = Math.min(minX, x); maxX = Math.max(maxX, x);
			minY = Math.min(minY, y); maxY = Math.max(maxY, y);
		}
	}
	const margin = 5;
	return [ Math.floor((gconf.origin.y - maxY) / gconf.cell.sizeY) - margin, Math.ceil((gconf.origin.y - minY) / gconf.cell.sizeY) + margin,
		Math.floor((minX - gconf.origin.x) / gconf.cell.sizeX) - margin, Math.ceil((maxX - gconf.origin.x) / gconf.cell.sizeX) + margin ];
}

test('DASOLIDAR 160m: caja geográfica (C1)', () => {
	const box = { west: -6.5, south: 42, east: -5.5, north: 43 };
	const zone = geometry.boxZone(g160, 'cell', box, 'EPSG:4326');
	const ref = referenceCells(g160, (x, y) => {
		const [lng, lat] = toWGS84(x, y);
		return lng >= box.west && lng <= box.east && lat >= box.south && lat <= box.north;
	}, rangeOfGeoBox(g160, box));
	assert.strictEqual(ref.size, 356918);
	assertSameCells(zone, ref);
});

test('DASOLIDAR 160m: polígono geográfico con hueco (C2)', () => {
	const geo = geometry.parsePolygonWKT('POLYGON((-6.01 41.21, -3.11 41.03, -2.21 42.31, -4.41 43.11, -6.31 42.61, -6.01 41.21),' +
		'(-4.51 41.81, -3.81 41.81, -3.81 42.21, -4.51 42.21, -4.51 41.81))');
	const zone = geometry.polygonZone(g160, 'cell', geo, 'EPSG:4326');
	const ref = referenceCells(g160, (x, y) => turf.booleanPointInPolygon(toWGS84(x, y), geo),
		rangeOfGeoBox(g160, { west: -6.31, south: 41.03, east: -2.21, north: 43.11 }));
	assertSameCells(zone, ref);
});

test('DASOLIDAR 160m: caja que se sale de la malla (C3)', () => {
	const box = { west: -9, south: 42, east: -6, north: 42.5 };
	const zone = geometry.boxZone(g160, 'cell', box, 'EPSG:4326');
	const ref = referenceCells(g160, (x, y) => {
		const [lng, lat] = toWGS84(x, y);
		return lng >= box.west && lng <= box.east && lat >= box.south && lat <= box.north;
	}, rangeOfGeoBox(g160, box));
	assert.strictEqual(ref.size, 192317);
	assertSameCells(zone, ref);
});

test('DASOLIDAR 160m: zona fuera de la malla devuelve una zona vacía', () => {
	const zone = geometry.boxZone(g160, 'cell', { west: 2, south: 50, east: 3, north: 51 }, 'EPSG:4326');
	assert.strictEqual(zone.ncells, 0);
});

test('DASOLIDAR 160m: caja y multipolígono en UTM', () => {
	const box = { west: 300123, south: 4600077, east: 420555, north: 4700999 };
	assertSameCells(geometry.boxZone(g160, 'cell', box, 'EPSG:25830'),
		referenceCells(g160, (x, y) => x >= box.west && x <= box.east && y >= box.south && y <= box.north, allRows(g160)));

	const geo = geometry.parsePolygonWKT('MULTIPOLYGON(((300013 4600013, 420013 4610013, 410013 4700013, 310013 4690013, 300013 4600013)),' +
		'((450013 4500013, 500013 4500013, 480013 4560013, 450013 4500013)))');
	assertSameCells(geometry.polygonZone(g160, 'cell', geo, 'EPSG:25830'),
		referenceCells(g160, (x, y) => turf.booleanPointInPolygon([x, y], geo), allRows(g160)));
});

test('DASOLIDAR: bloques que tocan un polígono UTM', () => {
	const geo = geometry.parsePolygonWKT('POLYGON((300013 4600013, 420013 4610013, 410013 4700013, 310013 4690013, 300013 4600013))');
	for (const gconf of [ g160, g10 ]) {
		const cg = geometry.containerGrid(gconf, 'block');
		const ref = new Set();
		for (let r = 0; r < cg.rows; r++) {
			for (let c = 0; c < cg.columns; c++) {
				const left = gconf.origin.x + c * cg.sizeX;
				const top = gconf.origin.y - r * cg.sizeY;
				if (turf.booleanIntersects(turf.bboxPolygon([left, top - cg.sizeY, left + cg.sizeX, top]), geo))
					ref.add(`${r}_${c}`);
			}
		}
		assertSameCells(geometry.polygonZone(gconf, 'block', geo, 'EPSG:25830'), ref);
	}
});

test('WorldClim 10m: caja y polígono geográficos', () => {
	const box = { west: -10.3, south: 35.2, east: 4.9, north: 44.05 };
	const range = [250, 350, 1000, 1150];
	assertSameCells(geometry.boxZone(w10, 'cell', box, 'EPSG:4326'),
		referenceCells(w10, (x, y) => x >= box.west && x <= box.east && y >= box.south && y <= box.north, range));

	const geo = geometry.parsePolygonWKT('POLYGON((-10.01 35.03, 5.02 36.01, 4.03 44.02, -9.04 44.03, -10.01 35.03))');
	assertSameCells(geometry.polygonZone(w10, 'cell', geo, 'EPSG:4326'),
		referenceCells(w10, (x, y) => turf.booleanPointInPolygon([x, y], geo), range));
});

test('DASOLIDAR 10m: un polígono grande se resuelve rápido (C5)', () => {
	// unos 536 millones de celdas: la versión anterior bloqueaba el servidor durante horas
	const geo = geometry.parsePolygonWKT('POLYGON((-6.01 41.21, -3.11 41.03, -2.21 42.31, -4.41 43.11, -6.31 42.61, -6.01 41.21))');
	const ini = Date.now();
	const zone = geometry.polygonZone(g10, 'cell', geo, 'EPSG:4326');
	// y el salto a un offset profundo es inmediato
	const last = [...geometry.zoneCells(zone, zone.ncells - 3)];
	const elapsed = Date.now() - ini;
	assert.ok(zone.ncells > 500e6);
	assert.strictEqual(last.length, 3);
	assert.ok(elapsed < 2000, `demasiado lento: ${elapsed} ms`);
});

test('paginación: las páginas concatenadas dan la zona completa', () => {
	const geo = geometry.parsePolygonWKT('POLYGON((-5.01 41.51, -4.02 41.52, -4.53 42.03, -5.01 41.51))');
	const zone = geometry.polygonZone(g160, 'cell', geo, 'EPSG:4326');
	const all = [...geometry.zoneCells(zone)].map(c => `${c.row}_${c.column}`);
	const pages = [];
	for (let offset = 0; offset < zone.ncells; offset += 997) {
		let n = 0;
		for (const c of geometry.zoneCells(zone, offset)) {
			pages.push(`${c.row}_${c.column}`);
			if (++n === 997)
				break;
		}
	}
	assert.deepStrictEqual(pages, all);
});

test('WKT no válidos: error 400', () => {
	for (const wktstr of [ 'esto no es WKT', 'POINT(1 2)', 'POLYGON((0 0, 1 1))', undefined ]) {
		assert.throws(() => geometry.parsePolygonWKT(wktstr), err => err.code === 400);
	}
});
