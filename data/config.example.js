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
 	
 	// google analytics
 	gaMeasurementId: "MEASUREMENT",
 	gaApiSecret: "SECRET",
 	gaURLbase: "URL"
}

module.exports = config