// tests de las utilidades de contraseñas e identificadores
// ejecutar con: npm test

const test = require('node:test');
const assert = require('node:assert');
const util = require('../js/util');

test('contraseñas: hash scrypt y verificación', async () => {
	const hash = await util.hashPassword('una:contraseña');
	assert.ok(util.isPasswordHash(hash));
	assert.ok(!hash.includes('una:contraseña'));
	assert.strictEqual(await util.verifyPassword('una:contraseña', hash), true);
	assert.strictEqual(await util.verifyPassword('otra', hash), false);
	// dos hashes de la misma contraseña son distintos (sal aleatoria)
	assert.notStrictEqual(await util.hashPassword('una:contraseña'), hash);
});

test('contraseñas: datos inválidos nunca verifican', async () => {
	for (const [password, stored] of [ [ 'x', 'x' ], [ 'x', null ], [ undefined, 'scrypt$a$b' ],
			[ 'x', 'scrypt$$' ], [ 'x', 'scrypt$abc' ] ])
		assert.strictEqual(await util.verifyPassword(password, stored), false);
});

test('identificadores: hash corto estable y anónimo diario', () => {
	assert.strictEqual(util.shortHash('token'), util.shortHash('token'));
	assert.strictEqual(util.shortHash('token').length, 12);
	assert.strictEqual(util.anonId('1.2.3.4'), util.anonId('1.2.3.4'));
	assert.notStrictEqual(util.anonId('1.2.3.4'), util.anonId('1.2.3.5'));
	// no es un hash fijo de la IP
	assert.notStrictEqual(util.anonId('1.2.3.4'), util.getHash('1.2.3.4'));
});
