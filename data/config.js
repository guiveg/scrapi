const config = {
	// node server
	port: 8008,
	
	// URI and location preparation
	userPath: "users",
	apisPath: "apis",
	dataPath: "data",
	
	// server
	scheme: "http",
	authority: "localhost:8008",
	prepath: "", 
	
	// users
	usersFile: "users.json",
	
	// lang
	nolang: "nolang",
	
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
 	
 	// timespan of a resource in the cache
 	daysCache: 3,
 	millisecsCleanCache: 60*60*1000, // every hour
 	
 	// google analytics
 	gaTrackId: 'GATRACKID'
}

module.exports = config