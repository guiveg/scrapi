#!/usr/bin/env node

// COMPROBACIÓN DE LOS RÁSTERES
// dic-26: recorre ./rasters y comprueba que cada GeoTIFF encaja con alguna malla de la configuración
// (dimensiones, origen y tamaño de celda) y que está organizado en bloques
// uso: node scripts/checkRasters.js [directorio]   (por defecto ./rasters)

const fs = require('fs');
const path = require('path');
const gdal = require('gdal-async');

const configs = {
	worldclim: require('../data/worldClimConfig.json'),
	dasolidar: require('../data/dasolidarConfig.json')
};

// mallas candidatas de todas las configuraciones
const grids = [];
for (const dataset in configs) {
	for (const [grid, gconf] of Object.entries(configs[dataset].config.gridConfigs))
		grids.push({ dataset, grid, gconf });
}

// recorro el directorio
const root = process.argv[2] ?? './rasters';
const files = [];
(function walk(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory())
			walk(full);
		else if (/\.tiff?$/i.test(entry.name))
			files.push(full);
	}
})(root);

// tolerancia relativa al comparar coordenadas
const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

let problems = 0;
const summary = {}; // dataset/grid -> { files, tipos, nodata }
for (const file of files) {
	const ds = gdal.open(file);
	try {
		const band = ds.bands.get(1);
		const size = ds.rasterSize;
		const gt = ds.geoTransform;
		const info = {
			type: band.dataType,
			nodata: band.noDataValue,
			scale: band.scale ?? 1,
			offset: band.offset ?? 0,
			block: `${band.blockSize.x}x${band.blockSize.y}`
		};
		const issues = [];

		// malla con las mismas dimensiones
		const candidates = grids.filter(g => g.gconf.columns === size.x && g.gconf.rows === size.y);
		const match = candidates.find(({ gconf }) =>
			close(gt[0], gconf.origin.x) && close(gt[3], gconf.origin.y) &&
			close(gt[1], gconf.cell.sizeX) && close(-gt[5], gconf.cell.sizeY) &&
			gt[2] === 0 && gt[4] === 0);
		if (candidates.length === 0)
			issues.push(`ninguna malla tiene ${size.x}x${size.y} píxeles`);
		else if (match == null)
			issues.push(`geotransformación [${gt.join(', ')}] distinta de la configurada para ` +
				candidates.map(g => `${g.dataset}/${g.grid}`).join(' o '));

		// organización en bloques (las lecturas de píxeles y teselas cuentan con ella)
		if (band.blockSize.y < 16 || band.blockSize.x === size.x && size.x > 512)
			issues.push(`no está organizado en bloques (${info.block}): las lecturas serán lentas`);
		if (match != null && (band.blockSize.x !== match.gconf.block.columns || band.blockSize.y !== match.gconf.block.rows))
			issues.push(`bloques de ${info.block}, la configuración espera ${match.gconf.block.columns}x${match.gconf.block.rows}`);
		if (info.nodata == null)
			issues.push('sin valor nodata');

		if (issues.length > 0) {
			problems++;
			console.log(`✗ ${file}\n    ${issues.join('\n    ')}`);
		}
		// resumen por malla
		const key = match != null ? `${match.dataset}/${match.grid}` : '(sin malla)';
		summary[key] ??= { files: 0, tipos: new Set(), nodata: new Set(), escalas: new Set() };
		summary[key].files++;
		summary[key].tipos.add(info.type);
		summary[key].nodata.add(String(info.nodata));
		summary[key].escalas.add(`${info.scale}/${info.offset}`);
	} finally {
		ds.close();
	}
}

console.log(`\n${files.length} ficheros revisados, ${problems} con problemas\n`);
for (const [key, s] of Object.entries(summary))
	console.log(`${key}: ${s.files} ficheros | tipo ${[...s.tipos].join(', ')} | nodata ${[...s.nodata].join(', ')} | escala/offset ${[...s.escalas].join(', ')}`);

process.exitCode = problems > 0 ? 1 : 0;
