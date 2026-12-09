SCRAPI: Semantic Configurable Raster API
==========
SCRAPI is a configurable generator of semantic REST APIs over raster files.
It originates from [CRAFTS](https://github.com/guiveg/crafts) and adapts its ideas to work directly 
with GeoTIFF raster files through [GDAL](https://gdal.org/).

This version serves two datasets:

* [WorldClim](https://www.worldclim.org/) climate and weather rasters (geographic grids of 10', 5', 2.5' and 30").
* DASOLiDAR forest rasters of Castile and León (Junta de Castilla y León), in ETRS89 / UTM 30N grids of 10 m, 40 m and 160 m.

The version described in the SCRAPI paper is tagged as [`v0.1`](https://github.com/guiveg/scrapi/tree/v0.1).


Requirements
==========

> [!IMPORTANT]  
> * Install [Node.js](https://nodejs.org/) 20 or later and npm. GDAL is bundled with the `gdal-async` package.
> * Download the raster files to serve and place them under `./rasters` (see the path templates in `./data/worldClimConfig.json` and `./data/dasolidarConfig.json`).
> * The rasters are expected to be tiled GeoTIFFs (blocks of 512x512) that match the grids of the configuration.


Installation
==========

Install the exact versions of the dependencies in `package-lock.json`:

`npm ci`


Configuration
----------
* Copy `./data/config.example.js` to `./data/config.js` and set the parameters of your deployment. All parameters are self-descriptive. Secrets (SMTP, analytics) and the root password live only in this file, which is not versioned.
* Copy `./data/users.example.json` to `./data/users.json` (or let SCRAPI create it with the root user on the first run) and replace the example passwords and tokens. Passwords are stored as scrypt hashes; plain-text passwords found at startup are migrated automatically.
* The API configurations are in `./apis/*.json`. Each API is built on one of the datasets of the server (`worldclim`, `dasolidar`), indicated in its `dataset` field (by default, its `apiId`), so several APIs can share a dataset, e.g. to publish a subset of its queries. Only root can create, update or delete APIs (`PUT` and `DELETE /apis/{apiId}`), and changes apply without restarting.
* The query templates use the same syntax as CRAFTS 3: `{{x}}` gives the whole SPARQL term of parameter `x` according to its type (`<iri>`, `"string"`, a number, `true`/`false`, or the space-separated terms of a list, ready for `VALUES`); `{{#x}}…{{/x}}` and `{{^x}}…{{/x}}` only include a fragment when `x` has a value or not. `{{{x}}}`, `{{.}}` and slots inside literals are not allowed (use `{{x}}^^<datatype>`, `STRDT` or `CONCAT`). SCRAPI resolves the queries itself; the template gives the equivalent SPARQL query returned in the `query` field of the response. Configurations with the previous syntax are migrated when SCRAPI starts (the previous file is kept as `./apis/<apiId>.json.bak`) and when they are uploaded with `PUT`.
* SCRAPI keeps the most used raster files open. After replacing raster files on disk, call `POST /apis/{apiId}/cleanCache` (or restart) so that they are reopened.
* Check that the rasters match the configured grids:

  `npm run check-rasters`


Execution
----------

Run SCRAPI from the root of the repository (the paths to `./rasters` and `./logs` are relative):

`NODE_ENV=production npm start`

The API documentation is served at `/docs`, and the one of each API at `/apis/{apiId}/docs/` (its OpenAPI specification is at `/apis/{apiId}/openapi.json`). The logs of the last days are available to root at `/logs`.

### Logs and analytics

The log and analytics scheme is shared with CRAFTS 3. Every log line is a flat JSON object with an `event` (`request`, `api`, `users`, `cache`, `rasters`, `startup`, `shutdown`, `error`…) and a `message` when it is meant to be read. Each request writes one `request` line with what was asked (`kind`: `resource`, `resources`, `query`, `api`, `apis`, `users`…; `target`: the element or query; `iris`), how it ended (`status`, `error`, `timeMilliseconds`), the rasters read (`rasters`) and the cache lookups (`cacheHits`, `cacheMisses`: the resources asked, or the query); counters that are zero are left out. With `gaMeasurementId` and `gaApiSecret`, each request also sends an `api_call` event to Google Analytics 4, in batches (every 5 s or 25 events): dimensions `kind`, `method`, `api_id`, `target` and `status_code`; metrics `duration_ms`, `num_iris`, `cache_hits`, `cache_misses` and `raster_reads`. Requests that come from a CRAFTS that composes a SCRAPI API (header `X-Crafts-Depth`) are logged but not sent: that CRAFTS counts them.


Deployment behind a reverse proxy
----------

SCRAPI can be served under a path prefix, e.g. `https://scrapi.gsic.uva.es/v2`, with a reverse proxy that strips the prefix (nginx: `location /v2/ { proxy_pass http://<host>:<port>/; }`). Then:

* Set `prepath: "/v2"` and the public `authority` in `./data/config.js`, so that the URLs in the responses are correct.
* Set `trustProxy` to the IP of the proxy. Otherwise every request will seem to come from the proxy, which affects the logs, the analytics and the optional rate limit (`rateLimit`).


Tests
----------

`npm test`

The tests need the development dependencies (`npm ci` installs them). They do not need the real rasters: they compare the cells and blocks returned for boxes and polygons with an exhaustive reference, and use small synthetic rasters for the value queries.


Help us to improve
==========
SCRAPI is available under an Apache 2.0 license. Please send us an email to [guiveg@tel.uva.es](mailto:guiveg@tel.uva.es) if you use or plan to use SCRAPI. Drop us also a message if you have comments or suggestions for improvement.
