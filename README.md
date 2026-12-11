# Arts and Cultures Org Finder

A web-based tool that lets you search for arts, culture, and educational organizations (such as museums, galleries, art centers, botanical gardens, theatres, etc.) near your chosen location. Combines accessibility, performance, and ease of use.

## Features

- **Location Search:** Enter a city or address to find nearby arts and culture organizations.
- **Radius Adjustment:** Specify the search area, from 5 km to 50 km.
- **More place types:** Includes art and craft stores, bookstores, cinemas, music venues, museums, galleries, theaters, libraries, and creative spaces.
- **Contact details:** Map results appear first. The app then checks listed websites for public contact pages and email addresses.
- **Interactive Results:** Sort by organization, website, contact, or type using the table headers.
- **CSV Export:** Download full results for further use.
- **Responsive Design:** Works on both desktop and mobile.

## Quick Start

- Clone the repository:
  ```bash
  git clone https://github.com/samarthgaggar/Arts-and-Culture-Org-Finder.git
  cd Arts-and-Culture-Org-Finder
  ```
- Run a local web server:
  ```bash
  python3 -m http.server 8000 --bind 127.0.0.1
  ```
- Open http://localhost:8000 in your browser.
- Run regression tests with `node --test tests/search.test.cjs`.

## How It Works

- Nominatim resolves the location, with Photon as a backup if Nominatim is unavailable. The results show the matched location and selected radius.
- Overpass searches OpenStreetMap nodes, ways, and relations within that radius. The app selects regional databases using Geofabrik coverage outlines and tries global servers when the matching regional servers fail.
- OpenStreetMap tags supply the initial website, email, and phone. The app uses Hexlet AllOrigins to check listed websites and linked contact pages for additional public contact details.
- CSV export includes the details found at download time. The table shows progress while website checks are running.

## Customization

- Update `placeConditions` and `getOrgType` in `app.js` to add place types.
- `overpass-regions.json` contains the seven [Geofabrik extract outlines](https://download.geofabrik.de/technical.html#polygons) used by [Dresel Overpass](https://ovp.dresel.systems/en/). Its coordinates come from the `.poly` files for Europe, Africa, Asia, North America, Central America, South America, and Australia and Oceania.
- Change color themes or layout by editing `style.css`.

## Accessibility

- The search form and sort buttons work with the keyboard. Search status and errors are announced through live regions.

## Troubleshooting

- If you find no results, try searching a larger city or increase the search radius.
- If the displayed place is different from the one you wanted, include a state, province, or country.
- Public map services can be busy, especially for large radii. If a search times out, try again or choose a smaller radius.
- OpenStreetMap coverage varies by location. Website checks can also miss contact details on pages that block automated requests or require JavaScript to display them.

## Credits

- Built on [OpenStreetMap](https://www.openstreetmap.org/) data and APIs.
- Created to improve public access to arts and culture programs.
- Contributions and improvements are welcomed via GitHub issues or pull requests.
