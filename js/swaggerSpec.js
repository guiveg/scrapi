const path = require('path');
const swaggerJsdoc = require('swagger-jsdoc');
const config = require('../data/config');

const options = {
	swaggerDefinition: {
		openapi: '3.0.0',
		info: {
			title: 'SCRAPI: Semantic Configurable Raster API',
			version: '2.0.0',
			// dic-26: anuncio de la documentación de cada API
			description: 'SCRAPI publishes raster datasets as configurable REST APIs. ' +
				'Each API also has its own OpenAPI specification at `/apis/{apiId}/openapi.json` ' +
				'and interactive documentation at `/apis/{apiId}/docs/`, with an operation for every ' +
				'query template and model element of the API.',
			license: {
				name: "Apache 2.0",
				url: "http://www.apache.org/licenses/LICENSE-2.0",
			},
			contact: {
				name: "Guillermo Vega-Gorgojo",
				url: "https://www.gsic.uva.es/members/guiveg",
				email: "guiveg@tel.uva.es",
			}
		},
		servers: [
			{
				url: config.scheme + '://' + config.authority + config.prepath
			}
		]
	},
	// dic-26: ruta absoluta, para que no dependa del directorio desde el que se arranca
	apis: [path.join(__dirname, '*.js')],
};

const swaggerSpec = swaggerJsdoc(options);

module.exports = swaggerSpec;