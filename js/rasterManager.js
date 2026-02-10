const gdal = require("gdal-async");

async function getPixels(path, rows, cols) {
	// abro fichero
	const ds = await gdal.openAsync(path);	
	// extraigo banda y valor de nodata
    const band = await ds.bands.getAsync(1);
    const nodata = band.noDataValue;
	// no extraigo tamaños (comprobados antes)
    //const rasterSize = await ds.rasterSizeAsync;    

	// inicializo salida
	const out = [];
	
	/*
	// extraigo valores con una única lectura
	const rmin = Math.min(...rows);
	const rmax = Math.max(...rows);
	const cmin = Math.min(...cols);
	const cmax = Math.max(...cols);
	const vals = await band.pixels.readAsync(cmin, rmin, cmax - cmin + 1, rmax - rmin + 1);
	for (let i=0; i<rows.length; i++) {		
		// leo el valor
		const ind = (rows[i] - rmin) * (1 + cmax - cmin) + (cols[i] - cmin);
		const val = vals[ind];
		// guardo
		if (Number.isNaN(nodata) ? Number.isNaN(val) : Math.fround(val) === Math.fround(nodata))
			out.push(null);
		else
			out.push(val);
	}*/
		
	// extraigo valores uno a uno
	for (let i=0; i<rows.length; i++) {
		const row = rows[i];
		const col = cols[i];
		// leo el valor
		const val = await band.pixels.readAsync(col, row, 1, 1);
		// guardo
		if (Number.isNaN(nodata) ? Number.isNaN(val[0]) : Math.fround(val[0]) === Math.fround(nodata))
			out.push(null);
		else
			out.push(val[0]);
	}
	
	// cierro fichero (sin esperar)
	ds.close();
	
	// devuelvo salida
	return out;
}

async function getPixelRow(path, row) {
	// abro fichero
	const ds = await gdal.openAsync(path);	
	// extraigo banda y valor de nodata
    const band = await ds.bands.getAsync(1);
    const nodata = band.noDataValue;
	// extraigo tamaño
    const rasterSize = await ds.rasterSizeAsync;    

	// extraigo valores
	const val = await band.pixels.readAsync(0, row, rasterSize.x, 1);
	
	// cierro fichero (sin esperar)
	ds.close();
	
	// devuelvo salida procesada
	const out = val.map( v => (Number.isNaN(nodata) ? Number.isNaN(v) : Math.fround(v) === Math.fround(nodata)) ? null : v );
	
	// devuelvo salida
	return out;
}

async function rasterStats(path) {
	// abro fichero
	const ds = await gdal.openAsync(path);	
	// extraigo banda y valor de nodata
    const band = await ds.bands.getAsync(1);
    const nodata = band.noDataValue;
	// extraigo tamaño
    const rasterSize = await ds.rasterSizeAsync;    

	// extraigo valores
	const val = await band.pixels.readAsync(0, 0, rasterSize.x, rasterSize.y);
	
	// cierro fichero (sin esperar)
	ds.close();
	
	// total celdas
	const ncells = val.length;
	
	console.log("nodata", nodata);
	console.log("val0", val[0]);
	const indfin = rasterSize.x * rasterSize.y - 1;
	console.log("valfin", val[indfin]);
	const esvalno = (Number.isNaN(nodata) ? Number.isNaN(val[0]) : Math.fround(val[0]) === Math.fround(nodata));
	const esvalsi = (Number.isNaN(nodata) ? Number.isNaN(val[indfin]) : Math.fround(val[indfin]) === Math.fround(nodata));
	console.log("esvalno", esvalno);
	console.log("esvalsi", esvalsi);	
	
	// celdas sin valores
	const nnodatacells = val.reduce(
		(count, item) => {
			return (Number.isNaN(nodata) ? Number.isNaN(item) : Math.fround(item) === Math.fround(nodata)) ? count + 1 : count;
	}, 0);

	// celdas con valores
	const ndatacells = val.reduce(
		(count, item) => {
			return (Number.isNaN(nodata) ? Number.isNaN(item) : Math.fround(item) === Math.fround(nodata)) ? count : count + 1;
	}, 0);
	
	// devuelvo salida
	return [ncells, nnodatacells, ndatacells];
}



module.exports = {
	getPixels,
	getPixelRow,
	rasterStats
}