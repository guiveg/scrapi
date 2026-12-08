// dic-26: MIGRACIÓN DE LAS PLANTILLAS DE CONSULTAS a la sintaxis de CRAFTS 3 (js/queryTemplate.js)
// (adaptada de migrateSlots en js/configMigrator.js de CRAFTS, sólo la parte SPARQL)
//
// - {{{x}}} y {{&x}} -> {{x}}
// - secciones que repetían el valor con {{.}}: {{#var}} <{{{.}}}>{{/var}} -> {{#var}} {{var}}{{/var}}
//   (una lista da ya todos sus términos) y {{#year}}... {{.}} ...{{/year}} -> ... {{year}} ...
// - <{{x}}> con x de tipo iri -> {{x}} (el hueco da ya la IRI entre < y >)
// - "{{x}}" con x de tipo string -> {{x}} (el hueco da ya el literal entre comillas)
// - un literal con huecos dentro ("...{{x}}..."^^tipo) -> STRDT(CONCAT("...", {{x}}, ..., ""), tipo)
//   (o CONCAT o STRLANG, según el literal), con las secciones fuera de las comillas
// Es idempotente: una plantilla ya migrada no cambia. Devuelve avisos de lo que conviene revisar.
const queryTemplate = require('./queryTemplate');

const SLOT = String.raw`\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}`;
const DOT = String.raw`\{\{\s*\.\s*\}\}`;

// tipo o idioma que sigue a un literal
const LITERAL_SUFFIX = /\^\^(?:<[^<>"\s]*>|[A-Za-z][\w-]*:[\w.-]*)|@[A-Za-z]+(?:-[A-Za-z0-9]+)*/y;
const IRI = /<[^<>"\s]*>/y;
// recorre la plantilla de izquierda a derecha y pasa cada literal entre comillas dobles (en una línea)
// con huecos o secciones dentro a replacer(literal, cuerpo, sufijo); las IRIs se saltan enteras
function replaceLiteralsWithTags(text, replacer) {
	let out = '';
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === '<') {
			IRI.lastIndex = i;
			const m = IRI.exec(text);
			if (m != null) {
				out += m[0];
				i += m[0].length;
				continue;
			}
		} else if (c === '"') {
			let j = i + 1;
			while (j < text.length && text[j] !== '"' && text[j] !== '\n')
				j += text[j] === '\\' ? 2 : 1;
			if (text[j] === '"') {
				const body = text.slice(i + 1, j);
				LITERAL_SUFFIX.lastIndex = j + 1;
				const suffix = LITERAL_SUFFIX.exec(text)?.[0];
				const end = j + 1 + (suffix?.length ?? 0);
				const literal = text.slice(i, end);
				out += body.includes('{{') ? replacer(literal, body, suffix) : literal;
				i = end;
				continue;
			}
		}
		out += c;
		i++;
	}
	return out;
}
const TAG = /\{\{\s*([#^/]?)\s*([A-Za-z_][A-Za-z0-9_]*|\.)\s*\}\}/g;

function literalToFunction(body, suffix, base) {
	// trozos del literal: texto y huecos, cada uno seguido de ", " (las secciones quedan fuera de las
	// comillas y pueden quitar trozos); el "" final cierra la lista de argumentos
	let out = '';
	let last = 0;
	for (const tag of body.matchAll(TAG)) {
		const text = body.slice(last, tag.index);
		if (text !== '')
			out += `"${text}", `;
		const [, kind, name] = tag;
		if (kind === '')
			out += base(name) === 'string' ? `{{${name}}}, ` : `STR({{${name}}}), `;
		else
			out += tag[0];
		last = tag.index + tag[0].length;
	}
	const rest = body.slice(last);
	if (rest !== '')
		out += `"${rest}", `;
	const concat = `CONCAT(${out}"")`;
	if (suffix == null)
		return concat;
	if (suffix.startsWith('@'))
		return `STRLANG(${concat}, "${suffix.slice(1)}")`;
	return `STRDT(${concat}, ${suffix.slice(2)})`;
}

// plantilla de una consulta -> { qt, notes }; qt es el mismo objeto si no cambia
function migrateTemplate(qt, where) {
	const notes = [];
	if (typeof qt.template !== 'string')
		return { qt, notes };
	const types = new Map((qt.parameters ?? []).map(par => [par.label, par.type ?? '']));
	const base = name => (types.get(name) ?? '').replace('[]', '');
	let t = qt.template
		.replace(/\{\{\{\s*([^{}]+?)\s*\}\}\}/g, '{{$1}}')
		.replace(/\{\{&\s*([^{}]+?)\s*\}\}/g, '{{$1}}');
	// secciones con {{.}}: el hueco pasa a ser el del parámetro de la sección
	t = t.replace(new RegExp(String.raw`\{\{#\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}([\s\S]*?)\{\{/\s*\1\s*\}\}`, 'g'), (m, name, body) => {
		if (!new RegExp(DOT).test(body) || !types.has(name))
			return m;
		const item = String.raw`<${DOT}>|"${DOT}"|'${DOT}'|${DOT}`;
		if (types.get(name).endsWith('[]')) {
			const single = body.match(new RegExp(String.raw`^(\s*)(?:${item})(\s*)$`));
			if (single == null) {
				notes.push(`${where}: the section {{#${name}}} repeats more than a value for each item; sections no longer iterate, review it`);
				return m;
			}
			return `{{#${name}}}${single[1]}{{${name}}}${single[2]}{{/${name}}}`;
		}
		return `{{#${name}}}${body.replace(new RegExp(item, 'g'), `{{${name}}}`)}{{/${name}}}`;
	});
	t = t.replace(new RegExp(`<${SLOT}>`, 'g'), (m, name) => base(name) === 'iri' ? `{{${name}}}` : m);
	t = t.replace(new RegExp(`(["'])${SLOT}\\1`, 'g'), (m, quote, name) => base(name) === 'string' ? `{{${name}}}` : m);
	// literales con huecos o secciones dentro
	t = replaceLiteralsWithTags(t, (literal, body, suffix) => {
		// sólo si todos los huecos son parámetros (si no, la validación dirá qué falla)
		for (const tag of body.matchAll(TAG)) {
			if (tag[2] === '.' || !types.has(tag[2]))
				return literal;
		}
		return literalToFunction(body, suffix, base);
	});
	if (t === qt.template)
		return { qt, notes };
	// una cadena que antes se pegaba sin comillas (fuera de una IRI) ahora es un literal
	try {
		const before = qt.template
			.replace(/\{\{\{\s*([^{}]+?)\s*\}\}\}/g, '{{$1}}')
			.replace(/\{\{&\s*([^{}]+?)\s*\}\}/g, '{{$1}}');
		for (const { name, context } of queryTemplate.sparqlSlotContexts(before, types.keys())) {
			if (context === 'term' && base(name) === 'string')
				notes.push(`${where}: "{{${name}}}" was pasted as is and now gives a quoted literal ("..."); review it`);
		}
	} catch {
		// plantilla antigua que no se puede analizar (p. ej. con {{.}}): sin aviso
	}
	notes.push(`${where}: placeholders updated ({{x}} is now the whole value: <iri>, "string" or number)`);
	return { qt: { ...qt, template: t }, notes };
}

// configuración de una API -> { config, changed, notes } (config es una copia si cambia)
function migrateApiConfig(config) {
	const notes = [];
	let changed = false;
	const queryTemplates = (config.queryTemplates ?? []).map(qt => {
		const result = migrateTemplate(qt, `queryTemplates.${qt.id}`);
		notes.push(...result.notes);
		changed ||= result.qt !== qt;
		return result.qt;
	});
	return { config: changed ? { ...config, queryTemplates } : config, changed, notes };
}

module.exports = { migrateTemplate, migrateApiConfig };
