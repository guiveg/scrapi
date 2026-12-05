const gdal = require("gdal-async");
const pLimit = require('p-limit').default;
const { LRUCache } = require('lru-cache');

// LIMITADORES DE LECTURAS GDAL

// Número máximo de peticiones raster completas activas, independientemente de su tipo
const limitRasterRequest = pLimit(12);
// Límites por tipo de petición
const limitPixelRequest = pLimit(8);
const limitTileRequest = pLimit(4);
const limitWindowRequest = pLimit(4);
// Número máximo de llamadas readAsync() activas en GDAL, sumando píxeles, teselas y ventanas
const limitGdalRead = pLimit(14);

// dic-26: tamaño máximo de una ventana (en píxeles) como última protección de la memoria
// (los procesadores aplican antes sus propios límites)
const MAX_WINDOW_PIXELS = 16 * 1024 * 1024;


// POOL DE DATASETS
// dic-26: abrir y cerrar el GeoTIFF en cada petición cuesta tiempo y pierde la caché de bloques de GDAL
// mantengo abiertos los ficheros más usados; un fichero sólo se cierra cuando ninguna petición lo está usando
const datasetPool = new LRUCache({
	max: 128, // ficheros abiertos como máximo
	ttl: 10 * 60 * 1000, // se cierran tras 10 minutos sin uso
	updateAgeOnGet: true,
	ttlAutopurge: true,
	dispose(entry) {
		entry.evicted = true;
		closeIfUnused(entry);
	}
});

async function acquireDataset(path) {
	let entry = datasetPool.get(path);
	if (entry == null) {
		entry = { opening: gdal.openAsync(path), ds: null, users: 0, evicted: false };
		datasetPool.set(path, entry);
	}
	entry.users++;
	try {
		entry.ds ??= await entry.opening;
		return entry;
	} catch (err) {
		// no se pudo abrir (p.ej. no existe): no lo dejo en el pool para reintentarlo en la siguiente petición
		entry.users--;
		if (datasetPool.get(path) === entry)
			datasetPool.delete(path);
		throw err;
	}
}

function releaseDataset(entry) {
	entry.users--;
	closeIfUnused(entry);
}

function closeIfUnused(entry) {
	if (entry.evicted && entry.users === 0 && entry.ds != null) {
		entry.ds.close();
		entry.ds = null;
	}
}

// cierra todos los ficheros (p.ej. tras sustituir rásteres en disco); los que estén en uso se cierran al terminar
function clearDatasetPool() {
	datasetPool.clear();
}


// BIG-LITTLE ENDIAN

const NATIVE_BYTE_ORDER = getNativeByteOrder();

function getNativeByteOrder() {
	const buffer = new ArrayBuffer(2);
	new Uint16Array(buffer)[0] = 0x0102;
	return new Uint8Array(buffer)[0] === 0x02
		? "little-endian"
		: "big-endian";
}


// VENTANAS

async function readWindow(path, request) {
	// primero espera en la cola de las ventanas y luego va a la cola global
	return limitWindowRequest(() => limitRasterRequest(() => readWindowInternal(path, request)));
}

async function readWindowInternal(path, request) {
	// abro fichero
	// dic-26: dataset del pool (abierto una vez y compartido entre peticiones)
	const entry = await acquireDataset(path);
	try {
		const ds = entry.ds;
		if (ds.bands.count() < 1)
			throw new Error(`El raster no contiene bandas: ${path}`);
		const band = await ds.bands.getAsync(1);
		const scale = band.scale ?? 1;
		const offset = band.offset ?? 0;
		const nodata = band.noDataValue;
		const datatype = String(band.dataType).toLowerCase();
		const rsize = await ds.rasterSizeAsync;
		
		if (!Number.isFinite(scale) || scale <= 0)
			throw new Error(`Escala no válida en ${path}: ${scale}`);
		if (!Number.isFinite(offset)) 
			throw new Error(`Offset no válido en ${path}: ${offset}`);
		
		// valido la petición (aunque ya está hecho antes)
		if (request == null ||
			!Number.isInteger(request.colini) ||
			!Number.isInteger(request.colfin) ||
			!Number.isInteger(request.rowini) ||
			!Number.isInteger(request.rowfin) ||
			request.colini < 0 ||
			request.colfin < 0 ||
			request.rowini < 0 ||
			request.rowfin < 0 ||
			request.colini >= rsize.x ||
			request.colfin >= rsize.x ||
			request.rowini >= rsize.y ||
			request.rowfin >= rsize.y ||
			request.colini > request.colfin ||
			request.rowini > request.rowfin)
				throw new RangeError(`Petición de ventana inválida para un raster de ${rsize.x}x${rsize.y} píxeles`);
		
		// calculo los parámetros de la lectura
		const xOffset = request.colini;
		const yOffset = request.rowini;
		const width = request.colfin - request.colini + 1;
		const height = request.rowfin - request.rowini + 1;
		if (width * height > MAX_WINDOW_PIXELS)
			throw new RangeError(`Ventana demasiado grande: ${width}x${height} píxeles (máx. ${MAX_WINDOW_PIXELS})`);
			
		// inicializo salida
		const out = {
			column: xOffset,
			row: yOffset,
			width,
			height,
			scale,
			offset,
			nodata,
			datatype
		};
		
		// leo la ventana
		out.values = await limitGdalRead(() => band.pixels.readAsync(xOffset, yOffset, width, height));

		return out;	
	}
	finally {
		releaseDataset(entry);
	}
}


// PIXELS

async function readPixels(path, requests) {
	// primero espera en la cola de los píxels y luego va a la cola global
	return limitPixelRequest(() => limitRasterRequest(() => readPixelsInternal(path, requests)));
}

async function readPixelsInternal(path, requests) {
	if (!Array.isArray(requests))
		throw new TypeError("requests debe ser un array");
	// abro fichero
	// dic-26: dataset del pool (abierto una vez y compartido entre peticiones)
	const entry = await acquireDataset(path);
	try {
		const ds = entry.ds;
		if (ds.bands.count() < 1)
			throw new Error(`El raster no contiene bandas: ${path}`);
		
		// extraigo banda, valor de nodata y tamaño
		const band = await ds.bands.getAsync(1);
		const scale = band.scale ?? 1;
		const offset = band.offset ?? 0;
		const nodata = band.noDataValue;
	    const bsize = band.blockSize; 
		const rsize = await ds.rasterSizeAsync;
		const dataType = await band.dataTypeAsync;
		
		if (!Number.isFinite(scale) || scale <= 0)
			throw new Error(`Escala no válida en ${path}: ${scale}`);
		if (!Number.isFinite(offset)) 
			throw new Error(`Offset no válido en ${path}: ${offset}`);		
		if (bsize.x <= 0 ||	bsize.y <= 0)
			throw new Error(`Tamaño de bloque no válido: ${bsize.x}x${bsize.y}`);
		
    	//console.log("path: ", path);  
	    //console.log("rows: ", rows);
	    //console.log("cols: ", cols);
    	//console.log("bsize: ", bsize);
	    //console.log("rsize: ", rsize);
		
		// inicializo salida
		const out = {
			rasterReads: 0,
			results: new Array(requests.length).fill(null) // inicializo a nulls
		};
		
		// defino el número de decimales y si hay que redondear según el tipo de dato y la escala
		const ndecs = numDecimals(scale);
		const isFloat = dataType === 'Float32' || dataType === 'Float64';
		const redondear = !isFloat && ndecs > 0;
		
		// blockKey -> lista de píxeles solicitados que pertenecen a ese bloque físico.
		const blocks = new Map();
		for (let i=0; i<requests.length; i++) {
			if (requests[i] == null)
				continue;
			// valido la solicitud
			if (!Number.isInteger(requests[i].column) ||
				!Number.isInteger(requests[i].row) ||
				requests[i].column < 0 ||
				requests[i].row < 0 ||
				requests[i].column >= rsize.x ||
				requests[i].row >= rsize.y
			)
				continue;
		
			const bx = Math.floor(requests[i].column / bsize.x);
			const by = Math.floor(requests[i].row / bsize.y);
			const key = `${bx},${by}`;
			
			let points = blocks.get(key);
			if (points == null) {
				points = [];
				blocks.set(key, points);
			}
			points.push( { x: requests[i].column, y: requests[i].row, ind: i });
		}
		//console.log("blocks: ", blocks);
		//console.log("out: ", out);

		/*
		 * Leo una sola vez cada bloque necesario.
		 *
		 * Las lecturas son deliberadamente secuenciales dentro de
		 * esta petición. El limitador global regula la concurrencia
		 * entre ésta y las demás peticiones de la API.
		 */
		for (const [key, points] of blocks) {
			const [bx, by] = key.split(",").map(Number);
		
			//console.log("key: ", key);
			//console.log("block: ", block);

			const xOff = bx * bsize.x;
			const yOff = by * bsize.y;
			const xSize = Math.min(bsize.x, rsize.x - xOff);
			const ySize = Math.min(bsize.y, rsize.y - yOff);
			
			//console.log("xOff: ", xOff);
			//console.log("yOff: ", yOff);
			//console.log("xSize: ", xSize);
			//console.log("ySize: ", ySize);

			// leo el bloque
			const values = await limitGdalRead(() => band.pixels.readAsync(xOff, yOff, xSize, ySize));
			out.rasterReads++;

			for (const point of points) {
				const pind = (point.y - yOff) * xSize + point.x - xOff;
				const storedValue = values[pind];
				
				if (isNoData(storedValue, nodata))
					continue;
				
				const physicalValue = storedValue * scale + offset;

				// Evitamos devolver Infinity o NaN si el raster
				// estuviese dañado o tuviese metadatos inválidos
				if (Number.isFinite(physicalValue)) {
					// aplicamos el redondeo si hace falta
					out.results[point.ind] = redondear
						? Number(physicalValue.toFixed(ndecs))
						: physicalValue;
				}
			}
		}
		
		return out;
	}
	finally {
		releaseDataset(entry);
	}
}


// TESELAS

async function readTiles(path, requests) {
	// primero espera en la cola de las teselas y luego va a la cola global
	return limitTileRequest(() => limitRasterRequest(() => readTilesInternal(path, requests)));
}

async function readTilesInternal(path, tileRequests) {
	if (!Array.isArray(tileRequests))
		throw new TypeError("tileRequests debe ser un array");
	
	// abro fichero
	// dic-26: dataset del pool (abierto una vez y compartido entre peticiones)
	const entry = await acquireDataset(path);
	try {
		const ds = entry.ds;
		if (ds.bands.count() < 1)
			throw new Error(`El raster no contiene bandas: ${path}`);
		
		// extraigo banda, scale, offset, valor de nodata y tamaño
		const band = await ds.bands.getAsync(1);
		const scale = band.scale ?? 1;
		const offset = band.offset ?? 0;
		const nodata = band.noDataValue;
		const datatype = String(band.dataType).toLowerCase();
		const rsize = await ds.rasterSizeAsync;
		
		if (!Number.isFinite(scale) || scale <= 0)
			throw new Error(`Escala no válida en ${path}: ${scale}`);
		if (!Number.isFinite(offset)) 
			throw new Error(`Offset no válido en ${path}: ${offset}`);
		
		// inicializo resultados
		const out = {
			rasterReads: 0,
			results: []		
		};
		const promesas = [];

		// una tarea por tesela
		for (let i = 0; i < tileRequests.length; i++) {
			const request = tileRequests[i];

			if (request?.block == null ||
				!Number.isInteger(request.blockColumn) ||
				!Number.isInteger(request.blockRow) ||
				!Number.isInteger(request.block.columns) ||
				!Number.isInteger(request.block.rows) ||
				request.blockColumn < 0 ||
				request.blockRow < 0 ||
				request.block.columns <= 0 ||
				request.block.rows <= 0)
				throw new RangeError(`Petición de tesela inválida en la posición ${i}`);

			const colini = request.blockColumn * request.block.columns;
			const rowini = request.blockRow * request.block.rows;
			const tileres = {
				width: Math.max(0, Math.min(request.block.columns, rsize.x - colini)),
				height: Math.max(0, Math.min(request.block.rows, rsize.y - rowini)),
				scale,
				offset,
				nodata,
				datatype,
				encoding: "base64",
				byteOrder: NATIVE_BYTE_ORDER
			};

			out.results.push(tileres);

			if (tileres.width === 0 || tileres.height === 0)
				continue;

			// la lectura espera en el limitador GDAL global
			promesas.push(limitGdalRead(async () => {
				const tval = await band.pixels.readAsync(
					colini, rowini, tileres.width, tileres.height
				);

				tileres.values = Buffer.from(
					tval.buffer,
					tval.byteOffset,
					tval.byteLength
				).toString("base64");
			}));

			out.rasterReads++;
		}

		await Promise.all(promesas);
		return out;
	}
	finally {
		releaseDataset(entry);
	}
}

function isNoData(value, noData) {
	if (Number.isNaN(value))
		return true;
	if (noData == null)
		return false;
	return value === noData;
}

// número de decimales de un número (dic-26: también en notación científica, p.ej. 1e-7)
function numDecimals(n) {
	if (!Number.isFinite(n))
		return 0;
	const [mantisa, exponente] = String(n).toLowerCase().split('e');
	const pos = mantisa.indexOf('.');
	const decimales = pos >= 0 ? mantisa.length - pos - 1 : 0;
	return Math.max(0, decimales - Number(exponente ?? 0));
}

module.exports = {
	clearDatasetPool,
	readPixels,
	readWindow,
	readTiles,
	isNoData,
	numDecimals
}