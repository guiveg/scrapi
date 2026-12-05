// tests de los procesadores y de la lectura de rásteres
// los rásteres de WorldClim se sustituyen por rásteres sintéticos generados en un directorio temporal
// ejecutar con: npm test

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gdal = require('gdal-async');

// preparo un directorio de trabajo temporal (los procesadores leen ./rasters y escriben ./logs)
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrapi-test-'));
process.chdir(workdir);

const dasolidar = require('../js/dasolidarProcessor');
const worldclim = require('../js/worldClimProcessor');
const rasterManager = require('../js/rasterManager');
const wcc = require('../data/worldClimConfig.json');

const DL = 'http://dasolidar.gsic.uva.es/data/';
const WC = 'http://climate.gsic.uva.es/data/';
const query = (processor, id, pars) => processor.answerQuery(null, { id, variables: [], template: '' }, pars, {});
const bindings = out => out.data.results.bindings;

// RÁSTERES SINTÉTICOS
// tavg de la malla 10m de WorldClim: valor = mes * 1000 + (fila / 60) * 100 + (fila % 10) * 10 + columna % 10, escala 0.1
const NODATA = -32768;
const NODATA_CELL = { row: 300, column: 1050 };
function storedValue(month, row, column) {
	if (row === NODATA_CELL.row && column === NODATA_CELL.column)
		return NODATA;
	// con una tendencia por latitud (filas), para que la media ponderada difiera de la simple
	return month * 1000 + Math.floor(row / 60) * 100 + (row % 10) * 10 + column % 10;
}
function createWorldClimRasters() {
	const gconf = wcc.config.gridConfigs['10m'];
	const dir = path.join(workdir, 'rasters/worldclim/wc2.1_10m_tavg');
	fs.mkdirSync(dir, { recursive: true });
	for (let m = 1; m <= 12; m++) {
		const mes = String(m).padStart(2, '0');
		const ds = gdal.open(path.join(dir, `wc2.1_10m_tavg_${mes}.tif`), 'w', 'GTiff',
			gconf.columns, gconf.rows, 1, gdal.GDT_Int16,
			[ 'TILED=YES', 'BLOCKXSIZE=512', 'BLOCKYSIZE=512', 'COMPRESS=DEFLATE' ]);
		ds.geoTransform = [ gconf.origin.x, gconf.cell.sizeX, 0, gconf.origin.y, 0, -gconf.cell.sizeY ];
		const band = ds.bands.get(1);
		band.noDataValue = NODATA;
		band.scale = 0.1;
		const values = new Int16Array(gconf.columns * gconf.rows);
		for (let r = 0; r < gconf.rows; r++)
			for (let c = 0; c < gconf.columns; c++)
				values[r * gconf.columns + c] = storedValue(m, r, c);
		band.pixels.write(0, 0, gconf.columns, gconf.rows, values);
		ds.close();
	}
}
createWorldClimRasters();


// DASOLIDAR

test('DASOLIDAR rasters: la variable usa su propia plantilla (I2)', async () => {
	const out = await query(dasolidar, 'rasters', { grid: DL + 'Grid_cyl_160m' });
	assert.strictEqual(bindings(out).length, 7);
	for (const b of bindings(out))
		assert.match(b.var.value, /^http:\/\/dasolidar\.gsic\.uva\.es\/data\/Variable_\w+$/);
});

test('DASOLIDAR: WKT no válido es un error del cliente', async () => {
	await assert.rejects(query(dasolidar, 'cellsInPolygon', { grid: DL + 'Grid_cyl_160m', polygon: 'POLYGON((1 2' }),
		err => err.code === 400);
});

test('DASOLIDAR: el mismo punto en UTM y en WGS84 da la misma celda', async () => {
	const [x, y] = [356789, 4612345];
	const [lng, lat] = require('proj4')('EPSG:25830', 'EPSG:4326', [x, y]);
	const utm = await query(dasolidar, 'cellOfPoint', { grid: DL + 'Grid_cyl_10m', isUTM: true, lng: x, lat: y });
	const geo = await query(dasolidar, 'cellOfPoint', { grid: DL + 'Grid_cyl_10m', isUTM: false, lng, lat });
	assert.strictEqual(bindings(utm).length, 1);
	assert.deepStrictEqual(bindings(utm), bindings(geo));
	// fila y columna esperadas
	assert.strictEqual(bindings(utm)[0].cell.value, DL + `Cell_cyl_10m_r${Math.floor((4790000 - y) / 10)}c${Math.floor((x - 164000) / 10)}`);
});

test('DASOLIDAR: paginación de una caja en la malla de 160 m', async () => {
	const pars = { isUTM: false, west: -4.81, south: 41.6, east: -4.7, north: 41.67 };
	const full = bindings(await query(dasolidar, 'cellsInBox', { ...pars, grid: DL + 'Grid_cyl_160m', limit: 10000 }));
	const paged = [];
	for (let offset = 0; offset < full.length; offset += 7)
		paged.push(...bindings(await query(dasolidar, 'cellsInBox', { ...pars, grid: DL + 'Grid_cyl_160m', limit: 7, offset })));
	assert.ok(full.length > 0);
	assert.deepStrictEqual(paged, full);
});


// WORLDCLIM

const box = { west: -5.0, south: 40.0, east: -4.0, north: 41.0 }; // 6 x 6 celdas en la malla 10m
const rasterPars = { grid: WC + 'Grid_10m', raster: [ WC + 'Raster_10m_tavg_c1970-2000' ] };

test('WorldClim pixelvaluesinbox: valores, nodata y paginación entre meses', async () => {
	const out = await query(worldclim, 'pixelvaluesinbox', { ...box, ...rasterPars, limit: 10000 });
	const all = bindings(out);
	assert.strictEqual(all.length, 36 * 12);
	for (const b of all) {
		const [, row, column] = b.cell.value.match(/_r(\d+)c(\d+)$/).map(Number);
		const month = Number(b.month.value.slice(2));
		const expected = Number((storedValue(month, row, column) * 0.1).toFixed(1));
		assert.strictEqual(Number(b.value.value), expected);
		assert.strictEqual(b.value.datatype, 'http://www.w3.org/2001/XMLSchema#decimal');
	}
	// páginas que cruzan los meses
	const paged = [];
	for (let offset = 0; offset < all.length; offset += 25)
		paged.push(...bindings(await query(worldclim, 'pixelvaluesinbox', { ...box, ...rasterPars, limit: 25, offset })));
	assert.deepStrictEqual(paged, all);
});

test('WorldClim avgpixelvaluesinpolygonGEO: media sin nodata', async () => {
	// polígono que incluye la celda nodata (fila 300, columna 1050)
	const polygon = 'POLYGON((-5.2 39.8, -4.8 39.8, -4.8 40.2, -5.2 40.2, -5.2 39.8))';
	const zone = require('../js/gridGeometry').polygonZone(wcc.config.gridConfigs['10m'], 'cell',
		require('../js/gridGeometry').parsePolygonWKT(polygon), 'EPSG:4326');
	const out = await query(worldclim, 'avgpixelvaluesinpolygonGEO', { polygon, ...rasterPars });
	assert.strictEqual(bindings(out).length, 12);
	for (const b of bindings(out)) {
		const month = Number(b.month.value.slice(2));
		let sum = 0, n = 0;
		for (const cell of require('../js/gridGeometry').zoneCells(zone)) {
			const v = storedValue(month, cell.row, cell.column);
			if (v !== NODATA) {
				sum += v * 0.1;
				n++;
			}
		}
		assert.strictEqual(Number(b.ncells.value), zone.ncells);
		assert.ok(n < zone.ncells, 'el polígono debería incluir la celda nodata');
		assert.ok(Math.abs(Number(b.avgval.value) - sum / n) < 0.051);
	}
});

test('WorldClim avgpixelvaluesinbox: paginación por meses', async () => {
	const all = bindings(await query(worldclim, 'avgpixelvaluesinbox', { ...box, ...rasterPars }));
	assert.deepStrictEqual(all.map(b => b.month.value), wcc.config.months.map(m => `--${m}`));
	const page = bindings(await query(worldclim, 'avgpixelvaluesinbox', { ...box, ...rasterPars, limit: 5, offset: 3 }));
	assert.deepStrictEqual(page, all.slice(3, 8));
});

test('WorldClim avgpixelvaluesinbox: media ponderada por área (weighted)', async () => {
	const tall = { west: -5, east: -4, south: 0, north: 60 }; // 360 filas x 6 columnas en la malla 10m
	const gconf = wcc.config.gridConfigs['10m'];
	const zone = require('../js/gridGeometry').boxZone(gconf, 'cell', tall, 'EPSG:4326');
	const pars = { ...tall, ...rasterPars, limit: 1 };
	const simple = bindings(await query(worldclim, 'avgpixelvaluesinbox', pars))[0];
	const weighted = bindings(await query(worldclim, 'avgpixelvaluesinbox', { ...pars, weighted: true }))[0];
	// medias esperadas (enero)
	let sum = 0, n = 0, wsum = 0, wn = 0;
	for (const cell of require('../js/gridGeometry').zoneCells(zone)) {
		const v = storedValue(1, cell.row, cell.column);
		if (v === NODATA)
			continue;
		const w = Math.cos((gconf.origin.y - (cell.row + 0.5) * gconf.cell.sizeY) * Math.PI / 180);
		sum += v; n++;
		wsum += w * v; wn += w;
	}
	assert.ok(Math.abs(Number(simple.avgval.value) - 0.1 * sum / n) < 0.051);
	assert.ok(Math.abs(Number(weighted.avgval.value) - 0.1 * wsum / wn) < 0.051);
	assert.notStrictEqual(simple.avgval.value, weighted.avgval.value);
});

test('WorldClim: una ventana demasiado grande es un error del cliente (C4)', async () => {
	const max = wcc.config.maxWindowCells;
	wcc.config.maxWindowCells = 100;
	try {
		await assert.rejects(query(worldclim, 'pixelvaluesinbox', { ...box, west: -10, ...rasterPars }),
			err => err.code === 400);
	} finally {
		wcc.config.maxWindowCells = max;
	}
});


// RASTER MANAGER

// GDAL (3.12) ya ajusta a float32 el nodata de las bandas Float32: este test protege ese comportamiento
test('rasterManager: nodata de un Float32 escrito con menos decimales (I11)', async () => {
	const file = path.join(workdir, 'float32.tif');
	const nodata = -3.40282346638529e+38; // así lo escriben muchas herramientas
	const ds = gdal.open(file, 'w', 'GTiff', 4, 1, 1, gdal.GDT_Float32);
	ds.geoTransform = [ 0, 1, 0, 0, 0, -1 ];
	ds.bands.get(1).noDataValue = nodata;
	ds.bands.get(1).pixels.write(0, 0, 4, 1, new Float32Array([ 1.5, nodata, 2.5, -1 ]));
	ds.close();
	// el double escrito no es representable en float32
	assert.notStrictEqual(Math.fround(nodata), nodata);
	const out = await rasterManager.readPixels(file, [0, 1, 2, 3].map(column => ({ row: 0, column })));
	assert.deepStrictEqual(out.results, [ 1.5, null, 2.5, -1 ]);
});
