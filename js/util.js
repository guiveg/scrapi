const crypto = require('crypto');
const fs = require('fs');
const fsPromises = fs.promises;

async function checkFile(path) {	
	try {
		await fsPromises.access(path, fs.constants.F_OK);
		return true;
	} catch(err) {
		return false;
	}
}

async function loadFile(path) {
	// leemos los datos
	let fh = null;
	try {
		fh = await fsPromises.open(path, 'r');
		let data = await fh.readFile('utf8');
		await fh.close();
		// parseamos y devolvemos
		let datos = JSON.parse(data);		
		return datos;
	}  catch(err) {
		// cierro el fichero si hace falta
		if (fh)
			await fh.close();
		// y terminamos lanzando un error
		throw new Error("Error loading the file with path " + path + ": " + err.message);
	}
}

async function saveFile(path, data) {
	// grabamos los datos
	let datos = JSON.stringify(data, undefined, 2); // salida bonita		
	let fh = null;
	try {
		fh = await fsPromises.open(path, 'w');
		await fh.write(datos);
		await fh.close();
	} catch(err) {	
		// cierro el fichero si hace falta		
		if (fh) 
			await fh.close();
		// borro el fichero si existiera
		await fsPromises.unlink(path);
		// y terminamos lanzando un error		
		throw new Error("Error writing the file with path " + path + ": " + err.message);
	}
}

async function deleteFile(path) {
	const existe = await checkFile(path);
	if (existe)
		await fsPromises.unlink(path);
}

function getHash(obj) {
	// serializo el objeto	
	const cadena = JSON.stringify(obj);
	// devuelvo el hash
	return crypto.createHash('md5').update(cadena).digest('hex');
}


// CONTRASEÑAS
// dic-26: se guardan con scrypt (incluido en Node) como "scrypt$<sal>$<hash>" en base64
const SCRYPT_KEYLEN = 64;

function scryptAsync(password, salt, keylen) {
	return new Promise((resolve, reject) => {
		crypto.scrypt(password, salt, keylen, (err, key) => err ? reject(err) : resolve(key));
	});
}

function isPasswordHash(stored) {
	return typeof stored === 'string' && stored.startsWith('scrypt$');
}

async function hashPassword(password) {
	const salt = crypto.randomBytes(16);
	const key = await scryptAsync(password, salt, SCRYPT_KEYLEN);
	return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

// compara en tiempo constante; devuelve false con cualquier dato inválido
async function verifyPassword(password, stored) {
	if (typeof password !== 'string' || !isPasswordHash(stored))
		return false;
	const [, salt, hash] = stored.split('$');
	const expected = Buffer.from(hash ?? '', 'base64');
	if (salt == null || expected.length === 0)
		return false;
	const key = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length);
	return crypto.timingSafeEqual(key, expected);
}


// IDENTIFICADORES PARA LOGS Y ANALÍTICAS
// dic-26: hash corto y estable (p.ej. de un token) para poder correlacionar logs sin guardar el valor
function shortHash(value) {
	return crypto.createHash('sha256').update(String(value)).digest('hex').substring(0, 12);
}

// identificador anónimo que cambia cada día: HMAC con una clave aleatoria en memoria que se renueva a diario
// (a diferencia de un MD5 de la IP, no se puede revertir probando todas las IPs)
let anonKey = null;
let anonDay = null;
function anonId(value) {
	const day = new Date().toISOString().substring(0, 10);
	if (day !== anonDay) {
		anonKey = crypto.randomBytes(32);
		anonDay = day;
	}
	return crypto.createHmac('sha256', anonKey).update(String(value)).digest('hex').substring(0, 32);
}


module.exports = {
	checkFile,
	loadFile,
	saveFile,
	deleteFile,
	getHash,
	isPasswordHash,
	hashPassword,
	verifyPassword,
	shortHash,
	anonId
}