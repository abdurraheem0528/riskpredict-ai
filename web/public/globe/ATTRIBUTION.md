# Globe imagery

Imagery: NASA Earth Observatory (Blue Marble, Black Marble)

Built by `scripts/build-globe-data.mjs` (`npm run globe-data`); committed so nothing is fetched at run time.

| File | Source | Size |
|---|---|---|
| `day.jpg` | Blue Marble Next Generation, December 2004, topography and bathymetry, `world.topo.bathy.200412.3x5400x2700.jpg` (5400×2700, 2,566,770 bytes), from <https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/december/world.topo.bathy.200412.3x5400x2700.jpg>. Resized to 4096×2048 in Chromium, JPEG quality 82 | 1,035,902 bytes |
| `night.jpg` | Black Marble 2016, 0.1° (3600×1800), `BlackMarble_2016_01deg.jpg` (779,638 bytes), from <https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_01deg.jpg>. Resized to 4096×2048 in Chromium, JPEG quality 82 | 426,065 bytes |
| `water.png` | Not downloaded: the land polygons of `public/map/countries.geojson` (Natural Earth 1:50m, public domain) filled in an equirectangular 4096×2048 raster, 1-bit grey, white is water. Used for the sun's glint on the sea | 37,975 bytes |

Licence: NASA imagery is not copyrighted and is free to reuse, with credit to NASA Earth Observatory
(NASA's [media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/)). The credit
line above is also shown in the map's attribution.
