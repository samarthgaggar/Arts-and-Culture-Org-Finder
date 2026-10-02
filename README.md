# Arts and Cultures Org Finder

A web-based tool that lets you search for arts, culture, and educational organizations (such as museums, galleries, art centers, botanical gardens, theatres, etc.) near your chosen location. Combines accessibility, performance, and ease of use.

## Features

- **Location Search:** Enter a city or address to find nearby arts and culture organizations.
- **Radius Adjustment:** Specify the search area, from 5 km to 50 km.
- **More place types:** Includes art and craft stores, bookstores, cinemas, music venues, museums, galleries, theaters, libraries, and creative spaces.
- **Contact details:** Results show up right away. The app tries to find contact pages in the background when a website is available.
- **Interactive Results:** Sort results by name, type, or contact. Fully keyboard and screen reader accessible.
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

- **Geolocation:** Converts the entered location to coordinates using OpenStreetMap Nominatim.
- **Data Query:** Uses Overpass API to locate arts, culture, and educational organizations in the vicinity, filtering by relevant tags.
- **Contact Information:** Shows contact details recorded in OpenStreetMap and checks websites for contact pages in the background.
- **Results Display:** Shows all matching organizations in an accessible format, allowing sorting and CSV export.

## Customization

- Modify search filters or add organization types directly in the Overpass API query inside `app.js`.
- Change color themes or layout by editing `style.css`.

## Accessibility

- Semantic HTML with strong color contrast, ARIA labels, and keyboard-friendly navigation.
- All interactive elements are screen reader compatible.

## Troubleshooting

- If you find no results, try searching a larger city or increase the search radius.
- If experience API/network errors, Overpass or Nominatim services may be rate-limited—wait a few minutes, then retry.
- If a service takes too long, the app shows an error instead of searching forever. It also tries a second Overpass server.
- Contact-page checks use a third-party proxy and may fail for some websites.
- OpenStreetMap coverage varies, so this will not contain every local business.

## Credits

- Built on [OpenStreetMap](https://www.openstreetmap.org/) data and APIs.
- Created to improve public access to arts and culture programs.
- Contributions and improvements are welcomed via GitHub issues or pull requests.
