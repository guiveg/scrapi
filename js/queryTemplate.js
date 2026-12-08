// dic-26: PLANTILLAS DE CONSULTAS (queryTemplates), con la misma sintaxis que CRAFTS 3
// (la parte SPARQL de js/queryTemplate.js de CRAFTS; SCRAPI no tiene plantillas SQL)
//
// En SCRAPI la plantilla no se envía a ningún punto SPARQL: la consulta la resuelve el procesador del
// conjunto de datos y la plantilla da la consulta SPARQL equivalente que se devuelve en "query".
//
// Una plantilla usa la sintaxis de Mustache con un significado propio:
// - {{x}}: el valor del parámetro x como término completo, según su tipo:
//     iri -> <http://...>, string -> "..." (escapada), integer y number -> 12, -3.5,
//     boolean -> true o false, listas -> los términos separados por espacios (para VALUES)
//   Dentro de una IRI (<.../{{x}}/...>) va el valor codificado como trozo de IRI (sólo string,
//   integer, number y boolean). Dentro de un literal no se admite: hay que usar CONCAT o STRDT con
//   el hueco fuera (p. ej. STRDT({{polygon}}, geo:wktLiteral) o {{polygon}}^^geo:wktLiteral).
//   Un parámetro opcional sin valor deja el hueco vacío.
// - {{#x}}...{{/x}}: el trozo sólo se incluye si x tiene valor (un boolean que vale true; una lista no
//   vacía); {{^x}}...{{/x}}: sólo si no lo tiene. No hay iteración.
// - {{! comentario }}
// No se admiten {{{x}}}, {{&x}}, {{.}}, parciales ({{>x}}), cambios de delimitadores ni nombres que
// no sean parámetros de la plantilla. js/templateMigrator.js pasa las plantillas anteriores a esta sintaxis.
const mustache = require('mustache');

const MARK_OPEN = '';
const MARK_CLOSE = '';
const MARK_PATTERN = /(\d+)/g;

class TemplateError extends Error {}

// árbol de tokens comprobado (con caché por plantilla)
const parsed = new Map();
function parse(template) {
	let entry = parsed.get(template);
	if (entry == null) {
		try {
			if (template.includes(MARK_OPEN) || template.includes(MARK_CLOSE))
				throw new TemplateError('the template contains reserved characters (U+E000, U+E001)');
			const tokens = mustache.parse(template);
			checkTokens(tokens);
			entry = { tokens };
		} catch (err) {
			entry = { error: err instanceof TemplateError ? err.message : `wrong Mustache syntax: ${err.message}` };
		}
		if (parsed.size > 1000)
			parsed.clear();
		parsed.set(template, entry);
	}
	if (entry.error)
		throw new TemplateError(entry.error);
	return entry.tokens;
}
function checkTokens(tokens) {
	for (const token of tokens) {
		const [type, name] = token;
		switch (type) {
			case 'text':
			case '!':
				break;
			case 'name':
				if (name === '.')
					throw new TemplateError('"{{.}}" is not allowed: sections do not iterate; use {{name}} (a list gives all its values)');
				break;
			case '#':
			case '^':
				if (name === '.')
					throw new TemplateError('sections must name a parameter');
				checkTokens(token[4]);
				break;
			case '&':
				throw new TemplateError(`"{{{${name}}}}" and "{{&${name}}}" are not allowed; use {{${name}}}`);
			case '>':
				throw new TemplateError(`partials ("{{>${name}}}") are not allowed`);
			case '=':
				throw new TemplateError('changing the delimiters is not allowed');
			default:
				throw new TemplateError(`unsupported Mustache tag "${type}"`);
		}
	}
}

// nombres que usa la plantilla (huecos y secciones)
function names(template) {
	const out = new Set();
	const walk = tokens => {
		for (const token of tokens) {
			if (token[0] === 'name' || token[0] === '#' || token[0] === '^')
				out.add(token[1]);
			if (token[0] === '#' || token[0] === '^')
				walk(token[4]);
		}
	};
	walk(parse(template));
	return out;
}

// un parámetro tiene valor si viene (o tiene valor por defecto), salvo false, "" o una lista vacía
function hasValue(value) {
	return value !== undefined && value !== null && value !== false && value !== ''
		&& !(Array.isArray(value) && value.length === 0);
}

// texto con marcas en los huecos, con las secciones resueltas
function expand(tokens, values, parameters, slots) {
	let out = '';
	for (const token of tokens) {
		const [type, name] = token;
		if (type === 'text')
			out += token[1];
		else if (type === 'name') {
			if (!parameters.has(name))
				throw new TemplateError(`"{{${name}}}" is not a parameter of the template`);
			slots.push(name);
			out += `${MARK_OPEN}${slots.length - 1}${MARK_CLOSE}`;
		} else if (type === '#' || type === '^') {
			if (!parameters.has(name))
				throw new TemplateError(`the section "{{${type}${name}}}" does not refer to a parameter of the template`);
			if (hasValue(values[name]) === (type === '#'))
				out += expand(token[4], values, parameters, slots);
		}
	}
	return out;
}

// literal SPARQL entre comillas dobles, escapado
function sparqlLiteral(value) {
	return '"' + String(value)
		.replaceAll('\\', '\\\\')
		.replaceAll('"', '\\"')
		.replaceAll("'", "\\'")
		.replaceAll('\n', '\\n')
		.replaceAll('\r', '\\r')
		.replaceAll('\t', '\\t') + '"';
}

// --- SPARQL -------------------------------------------------------------------------------
// contexto de cada marca: "iri" (dentro de <...>), "literal" (dentro de una cadena), "comment" o "term"
const IRIREF = /<[^<>"{}|^`\\\u0000- ]*>/y;
function sparqlContexts(text) {
	const contexts = new Map();
	const mark = (from, to, context) => {
		for (const m of text.slice(from, to).matchAll(MARK_PATTERN))
			contexts.set(Number(m[1]), context);
	};
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === '#') {
			const end = text.indexOf('\n', i);
			const stop = end === -1 ? text.length : end;
			mark(i, stop, 'comment');
			i = stop;
		} else if (c === '"' || c === "'") {
			const quote = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
			let j = i + quote.length;
			while (j < text.length && !text.startsWith(quote, j))
				j += text[j] === '\\' ? 2 : 1;
			const stop = Math.min(text.length, j + quote.length);
			mark(i, stop, 'literal');
			i = stop;
		} else if (c === '<') {
			IRIREF.lastIndex = i;
			const m = IRIREF.exec(text);
			if (m != null) {
				mark(i, i + m[0].length, 'iri');
				i += m[0].length;
			} else
				i++;
		} else if (c === MARK_OPEN) {
			const end = text.indexOf(MARK_CLOSE, i);
			contexts.set(Number(text.slice(i + 1, end)), 'term');
			i = end + 1;
		} else
			i++;
	}
	return contexts;
}
function sparqlTerm(value, type) {
	switch (type) {
		case 'iri':
			return `<${value}>`;
		case 'string':
			return sparqlLiteral(value);
		case 'boolean':
			return value ? 'true' : 'false';
		default: // integer, number
			return String(value);
	}
}
function renderSparql(template, parameters, values) {
	const slots = [];
	const text = expand(parse(template), values, parameters, slots);
	const contexts = sparqlContexts(text);
	return text.replace(MARK_PATTERN, (_, n) => {
		const name = slots[Number(n)];
		const type = parameters.get(name);
		const isList = type.endsWith('[]');
		const base = isList ? type.slice(0, -2) : type;
		const context = contexts.get(Number(n));
		const value = values[name];
		if (context === 'literal')
			throw new TemplateError(`"{{${name}}}" is inside a literal; write it outside, e.g. CONCAT("...", {{${name}}})`);
		if (context === 'iri') {
			if (base === 'iri' && !isList)
				throw new TemplateError(`"{{${name}}}" is an IRI: write {{${name}}} without "<" and ">"`);
			if (isList)
				throw new TemplateError(`"{{${name}}}" is a list and cannot be part of an IRI`);
			return value == null ? '' : encodeURIComponent(String(value));
		}
		if (value == null)
			return '';
		return isList ? value.map(v => sparqlTerm(v, base)).join(' ') : sparqlTerm(value, base);
	});
}

// contexto de cada hueco de una plantilla SPARQL con todas las secciones {{#x}} incluidas:
// [{ name, context }] con context "iri", "literal", "comment" o "term" (para la migración)
function sparqlSlotContexts(template, parameterNames) {
	const slots = [];
	const values = Object.fromEntries([...parameterNames].map(name => [name, true]));
	const text = expand(parse(template), values, new Set(parameterNames), slots);
	const contexts = sparqlContexts(text);
	return slots.map((name, n) => ({ name, context: contexts.get(n) }));
}

// --- interfaz -------------------------------------------------------------------------------
function parameterTypes(qtemp) {
	return new Map((qtemp.parameters ?? []).map(par => [par.label, par.type]));
}
// SPARQL: texto de la consulta
function toSparql(qtemp, values) {
	return renderSparql(qtemp.template, parameterTypes(qtemp), values);
}

module.exports = {
	TemplateError,
	parse,
	names,
	hasValue,
	toSparql,
	sparqlSlotContexts
};
