SCRAPI: Semantic Configurable Raster API
==========
SCRAPI is a configurable generator of semantic REST APIs over raster files.
It originates from [CRAFTS](https://github.com/guiveg/crafts) and adapts its ideas to work directly 
with GeoTIFF raster files through [GDAL](https://gdal.org/).

This version has been tested with the [WorldClim dataset](https://www.worldclim.org/).
Future releases will incorporate additional scenarios involving RDF stores, raster data, and vector layers.


Requirements
==========

> [!IMPORTANT]  
> * Install [Node.js and npm](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm).
> * Ensure you have a functional[GDAL](https://gdal.org/) installation available in your system path, 
as it is required to read and process WorldClim raster files.
> * Download the required raster files from the [WorldClim website](https://www.worldclim.org/) to serve them through SCRAPI.


Installation
==========

Install all project dependencies:

`npm install`


Configuration
----------
SCRAPI can be customized through simple configuration files:

* Edit the `./data/config.js` file to set the parameters of your deployment. All parameters are self-descriptive.
* This version is pre-configured for the *WorldClim* dataset and expects raster files to be located under `./rasters`.
* Check and, if needed, adjust the path templates for weather and climate rasters in `./data/worldClimConfig.js`.


Execution
----------

Run SCRAPI with:

`node scrapi_app.js`

Once running, SCRAPI exposes a REST API based on your configuration and the available raster data.

Help us to improve
==========
SCRAPI is available under an Apache 2.0 license. Please send us an email to [guiveg@tel.uva.es](mailto:guiveg@tel.uva.es) if you use or plan to use SCRAPI. Drop us also a message if you have comments or suggestions for improvement.
