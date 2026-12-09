const config = {
	// node server
	port: 8008,
	
	// URI and location preparation
	userPath: "users",
	apisPath: "apis",
	dataPath: "data",
	
	// servidor pruebas
	scheme: "http",
	authority: "localhost:8008",
	prepath: "",
	
	// proxy inverso (dic-26)
	// IP (o lista de IPs/rangos) del proxy en el que se confía para X-Forwarded-For; false si no hay proxy
	// p.ej. "192.0.2.10" o ["192.0.2.10", "192.0.2.11"]
	trustProxy: false,
	
	// límite de peticiones por cliente (dic-26); desactivado si es null o no está
	// p.ej. { windowMs: 60 * 1000, limit: 600 } para 600 peticiones por minuto
	rateLimit: null,
	
	// validación de las respuestas contra el esquema OpenAPI (dic-26)
	// por defecto sólo fuera de producción (NODE_ENV !== "production")
	// validateResponses: true,
	
	// users
	usersFile: "users.json",
	
	// root
	root: 'changeme',
	rootEmail: 'changeme@email.com',	
	
	// SMTP server
	smtpServer: {
		host: "EMAIL_SERVER",
		port: 465,
		secure: true,
		auth: {
			user: 'USER',
			pass: 'PASSWORD'
		}
 	},
 	
 	defaultOptions: {
 	   compactQueries: true,
       singletonArrays: "collapse",
       cache: {
         maxSize: 1024 * 1024 * 1024, // 1GB
         // maxEntrySize: 50 * 1024 * 1024, // tamaño máximo de una entrada (por defecto, un 5% de maxSize)
         ttl: 1000 * 60 * 60 * 24 * 3, // 3 días,
		 ttlAutopurge: true, // se borra pasado el ttl
		 updateAgeOnGet: true // se renueva el ttl con la lectura
       },
       endpoints: {
       	 queryPostThreshold: 4 * 1024, // 4 KB
    	 maxConcurrentQueries: {
    	 	defaultValue: 4,
    	 	min: 1,
    	 	max: 32
    	 },
    	 resourcePage: {
    	 	defaultValue: 100,
    	 	min: 10,
    	 	max: 300
    	 },
    	 limit: {
    	 	defaultValue: 10000,
    	 	min: 1000,
    	 	max: 100000
    	 }
       }
	},
 	
 	// Google Analytics 4: one "api_call" event per request, sent in batches (see README)
 	gaMeasurementId: "MEASUREMENT",
 	gaApiSecret: "SECRET",
 	gaURLbase: "https://www.google-analytics.com/mp/collect"
}

module.exports = config