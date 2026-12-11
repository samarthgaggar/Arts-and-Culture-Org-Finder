const globalPlaceServices = [
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const geocodeCache = new Map();
const placesCache = new Map();
const contactCache = new Map();

let elements;
let currentResults = [];
let currentSortColumn = null;
let currentSortDirection = 'asc';
let searchInProgress = false;
let contactController;
let regionCoverage;
let lastGeocodeRequest = 0;

document.addEventListener('DOMContentLoaded', initializeApp);

function initializeApp() {
    const ids = {
        form: 'search-form',
        locationInput: 'location-input',
        radiusSlider: 'radius-slider',
        radiusDisplay: 'radius-display',
        searchBtn: 'search-btn',
        resultsSection: 'results-section',
        resultsCount: 'results-count',
        resultsLocation: 'results-location',
        contactStatus: 'contact-status',
        loadingContainer: 'loading-container',
        errorMessage: 'error-message',
        tableContainer: 'table-container',
        resultsTbody: 'results-tbody',
        downloadCsvBtn: 'download-csv'
    };
    elements = Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, document.getElementById(id)]));

    elements.form.addEventListener('submit', event => {
        event.preventDefault();
        void handleSearch();
    });
    elements.radiusSlider.addEventListener('input', updateRadiusDisplay);
    elements.downloadCsvBtn.addEventListener('click', downloadCsv);

    for (const header of document.querySelectorAll('.sortable')) {
        header.querySelector('button').addEventListener('click', () => handleSort(header.dataset.column));
    }
    updateRadiusDisplay();
}

function updateRadiusDisplay() {
    const { value, min, max, style } = elements.radiusSlider;
    style.setProperty('--value', `${(value - min) / (max - min) * 100}%`);
    elements.radiusDisplay.textContent = `${value} km`;
}

async function handleSearch() {
    if (searchInProgress) return;

    const location = elements.locationInput.value.trim();
    if (!location) {
        showError('Please enter a location to search.');
        elements.locationInput.focus();
        return;
    }

    searchInProgress = true;
    const radiusKm = Number(elements.radiusSlider.value);
    contactController?.abort();
    contactController = new AbortController();
    showLoading();

    try {
        const coords = await geocodeLocation(location);
        elements.resultsLocation.textContent = `Near ${coords.display_name || location} · ${radiusKm} km radius`;
        updateLoadingMessage('Searching for nearby organizations…');
        const organizations = await searchCulturalOrganizations(coords, radiusKm * 1000);
        displayResults(organizations);

        // show the mapped results while the websites are still loading
        void processContactPagesFast(organizations, contactController.signal);
    } catch (error) {
        showError(error.message);
    } finally {
        searchInProgress = false;
        hideLoading();
    }
}

async function readResponse(url, read, options, timeoutMs) {
    const controller = new AbortController();
    const parent = options.signal;
    const cancel = () => controller.abort();
    if (parent?.aborted) cancel();
    parent?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, timeoutMs);

    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        if (!response.ok) throw new Error(`The service returned HTTP ${response.status}.`);
        return await read(response);
    } catch (error) {
        if (controller.signal.aborted) throw new Error('The request timed out or was canceled.');
        if (error instanceof TypeError) throw new Error('Could not connect to the service.');
        throw error;
    } finally {
        clearTimeout(timeout);
        parent?.removeEventListener('abort', cancel);
    }
}

function fetchJson(url, options = {}, timeoutMs = 8000) {
    return readResponse(url, async response => {
        try {
            return await response.json();
        } catch (error) {
            // overpass can send an xml error page even when we ask for json
            if (error.name === 'SyntaxError') throw new Error('The service returned an unreadable response.');
            throw error;
        }
    }, options, timeoutMs);
}

function saveToCache(cache, key, value, minutes, limit = 50) {
    if (cache.has(key)) cache.delete(key);
    if (cache.size >= limit) cache.delete(cache.keys().next().value);
    cache.set(key, { value, expires: Date.now() + minutes * 60000 });
}

function readFromCache(cache, key) {
    const entry = cache.get(key);
    if (entry?.expires > Date.now()) return entry.value;
    cache.delete(key);
}

function validCoordinates(lat, lon) {
    return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180;
}

async function geocodeLocation(location) {
    const key = location.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
    const cached = readFromCache(geocodeCache, key);
    if (cached) return cached;

    const query = encodeURIComponent(location);
    const providers = [
        async () => {
            // nominatim asks clients to make at most one request per second
            const delay = 1000 - (Date.now() - lastGeocodeRequest);
            if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
            lastGeocodeRequest = Date.now();

            const data = await fetchJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${query}`);
            if (!Array.isArray(data)) throw new Error('Invalid location response.');
            if (!data.length) return null;
            const { lat, lon, display_name } = data[0];
            return { lat: parseFloat(lat), lon: parseFloat(lon), display_name };
        },
        async () => {
            const data = await fetchJson(`https://photon.komoot.io/api/?limit=1&q=${query}`, {}, 5000);
            if (!Array.isArray(data?.features)) throw new Error('Invalid location response.');
            if (!data.features.length) return null;
            const { geometry, properties = {} } = data.features[0];
            const [lon, lat] = geometry?.coordinates || [];
            const { name, city, state, country } = properties;
            return { lat, lon, display_name: [...new Set([name, city, state, country].filter(Boolean))].join(', ') };
        }
    ];

    for (const lookup of providers) {
        let coords;
        try {
            coords = await lookup();
            if (coords && !validCoordinates(coords.lat, coords.lon)) throw new Error('Invalid location coordinates.');
        } catch {
            continue;
        }
        if (!coords) throw new Error('Location not found. Try a city and country or a more complete address.');

        saveToCache(geocodeCache, key, coords, 60);
        return coords;
    }

    throw new Error('The location services are unavailable. Please try again shortly.');
}

const venueAmenities = 'cinema;music_venue;concert_hall;events_venue;arts_centre;theatre;community_centre;visitor_centre;planetarium;spa;cultural_centre;exhibition_centre';
const shopTypes = new Map([
    ['art', 'Art Store'],
    ['craft', 'Craft Store'],
    ['musical_instrument', 'Music Store'],
    ['music', 'Music Store'],
    ['books', 'Bookstore'],
    ['antiques', 'Antiques Store']
]);
const placeConditions = [
    `lrs_in(t["shop"], "${[...shopTypes.keys()].join(';')}")`,
    `lrs_in(t["amenity"], "${venueAmenities}")`,
    't["amenity"] == "library" && t["library:type"] != "academic"',
    'lrs_in(t["tourism"], "museum;gallery;zoo;aquarium")',
    'lrs_in(t["leisure"], "botanical_garden;wildlife_hide;arboretum;spa;yoga;dance;arts_centre")',
    'lrs_in(t["garden:type"], "botanical;rose;japanese;herb;sculpture")',
    't["leisure"] == "garden" && is_tag("garden:type")',
    't["leisure"] == "nature_reserve" && t["visitor_centre"] == "yes"',
    't["information"] == "visitor_centre"',
    't["landuse"] == "arboretum"',
    't["building"] == "conservatory"',
    't["greenhouse"] == "yes" && is_tag("tourism")',
    't["leisure"] == "park" && is_tag("operator") && (is_tag("website") || is_tag("contact:website"))',
    't["leisure"] == "park" && t["tourism"] == "attraction"',
    't["amenity"] == "education_centre" && lrs_in(t["education:type"], "environmental;nature")',
    't["man_made"] == "observatory"',
    'lrs_in(t["sport"], "yoga;pilates")',
    't["historic"] == "museum"',
    't["tourism"] == "attraction" && t["historic"] == "yes"',
    'is_tag("craft")',
    't["amenity"] == "workshop" && is_tag("workshop:type")'
];

function buildPlacesQuery({ lat, lon }, radius, timeout) {
    const area = `(around:${radius},${lat},${lon})`;
    const predicate = placeConditions.map(condition => `(${condition})`).join(' ||\n');
    // check the tags in one radius scan to avoid a spatial lookup for each type
    return `[out:json][timeout:${timeout}];\nnwr["name"]${area}(if:${predicate});\nout body center qt;`;
}

function regionTouchesSearch(ring, { lat, lon }, radius) {
    const kmPerDegree = 111.195;
    const latitudeScale = Math.cos(Math.min(90, Math.abs(lat) + radius / (kmPerDegree * 1000)) * Math.PI / 180);
    const limit = radius / 1000 + 0.1;

    // the extract outlines are split at the dateline, so check both sides
    return [lon, lon - 360, lon + 360].some(center => {
        let inside = false;
        for (let i = 1; i < ring.length; i++) {
            const [left, bottom] = ring[i - 1];
            const [right, top] = ring[i];
            if ((bottom > lat) !== (top > lat) && center < left + (right - left) * (lat - bottom) / (top - bottom)) {
                inside = !inside;
            }
            const ax = (left - center) * kmPerDegree * latitudeScale;
            const ay = (bottom - lat) * kmPerDegree;
            const dx = (right - left) * kmPerDegree * latitudeScale;
            const dy = (top - bottom) * kmPerDegree;
            const lengthSquared = dx * dx + dy * dy;
            const t = lengthSquared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0;
            if (Math.hypot(ax + t * dx, ay + t * dy) <= limit) return true;
        }
        return inside;
    });
}

async function regionalPlaceServices(coords, radius) {
    regionCoverage ??= await fetchJson('overpass-regions.json', {}, 3000).catch(() => null);
    return Object.entries(regionCoverage || {})
        .filter(([, rings]) => rings.some(ring => regionTouchesSearch(ring, coords, radius)))
        .map(([region]) => `https://ovp.dresel.systems/${region}/interpreter`);
}

async function fetchPlaces(endpoint, query, timeout, signal) {
    try {
        const data = await fetchJson(endpoint, {
            method: 'POST',
            body: new URLSearchParams({ data: query }),
            signal
        }, timeout);
        if (!data?.remark && Array.isArray(data?.elements)) return data.elements;
    } catch {
        // try the next provider on a timeout, network error, or html response
    }
    return null;
}

async function searchCulturalOrganizations(coords, radius) {
    if (!validCoordinates(coords.lat, coords.lon) || !Number.isFinite(radius) || radius < 5000 || radius > 50000) {
        throw new Error('Enter a valid location and choose a radius from 5 to 50 km.');
    }

    const cacheKey = `${coords.lat},${coords.lon},${radius}`;
    const cached = readFromCache(placesCache, cacheKey);
    if (cached) return cached.map(org => ({ ...org }));

    const regional = await regionalPlaceServices(coords, radius);
    const timeout = radius > 25000 ? 40 : 18;
    const query = buildPlacesQuery(coords, radius, timeout);
    let places;
    if (regional.length) {
        const responses = await Promise.all(regional.map(endpoint => fetchPlaces(endpoint, query, (timeout + 3) * 1000)));
        if (responses.every(Array.isArray)) places = responses.flat();
    }

    if (!places) {
        if (regional.length) updateLoadingMessage('Trying another places service…');
        const controller = new AbortController();
        try {
            places = await Promise.any(globalPlaceServices.map(async endpoint => {
                const response = await fetchPlaces(endpoint, query, (timeout + 3) * 1000, controller.signal);
                if (!response) throw new Error('The places service did not return results.');
                return response;
            }));
        } catch {
            throw new Error('The places services could not complete the search. Try again shortly or choose a smaller radius.');
        } finally {
            controller.abort();
        }
    }

    const organizations = parsePlaces(places, coords);
    saveToCache(placesCache, cacheKey, organizations, 15, 15);
    return organizations.map(org => ({ ...org }));
}

function parsePlaces(places, coords) {
    const byName = new Map();
    const organizations = [];

    for (const place of places) {
        const tags = place?.tags;
        const name = typeof tags?.name === 'string' ? tags.name.trim() : '';
        if (!name || isExcluded(tags)) continue;

        const type = getOrgType(tags);
        if (type === 'Cultural Organization') continue;
        const org = {
            name,
            type,
            website: extractWebsite(tags),
            email: extractEmail(tags),
            phone: extractPhone(tags),
            contactPage: extractWebUrl(tags['contact:form'], tags['contact:contact_page']),
            address: extractAddress(tags),
            lat: place.lat ?? place.center?.lat,
            lon: place.lon ?? place.center?.lon
        };
        const key = name.normalize('NFC').toLowerCase();
        if (!byName.has(key)) byName.set(key, []);
        const matches = byName.get(key);

        // a venue can be mapped as both a point and a building
        const duplicate = matches.find(other => other.type === org.type
            && (!other.address || !org.address || other.address === org.address)
            && distanceKm(other, org) < 0.06);
        if (duplicate) {
            for (const field of ['website', 'email', 'phone', 'contactPage', 'address']) {
                duplicate[field] ||= org[field];
            }
        } else {
            matches.push(org);
            organizations.push(org);
        }
    }

    const distances = new Map(organizations.map(org => [org, distanceKm(coords, org)]));
    return organizations.sort((a, b) => distances.get(a) - distances.get(b) || a.name.localeCompare(b.name));
}

function distanceKm(a, b) {
    if (!validCoordinates(a.lat, a.lon) || !validCoordinates(b.lat, b.lon)) return Infinity;
    const radians = Math.PI / 180;
    const deltaLat = (b.lat - a.lat) * radians;
    const deltaLon = (b.lon - a.lon) * radians;
    const h = Math.sin(deltaLat / 2) ** 2
        + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(deltaLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(Math.min(h, 1)));
}
function getOrgType(tags) {
    const shopType = shopTypes.get(tags.shop);
    if (shopType) return shopType;
    if (['music_venue', 'concert_hall', 'events_venue'].includes(tags.amenity)) return 'Performance Venue';
    if (tags.amenity === 'cinema') return 'Cinema';
    if (tags.tourism === 'museum') return 'Museum';
    if (tags.tourism === 'gallery') return 'Art Gallery';
    if (tags.amenity === 'arts_centre' || tags.leisure === 'arts_centre') return 'Arts Center';
    if (tags.amenity === 'theatre') return 'Theatre';
    if (tags.amenity === 'library') return 'Library';
    if (tags.amenity === 'community_centre') return 'Community Center';
    if (tags.amenity === 'exhibition_centre') return 'Exhibition Center';
    if (tags.amenity === 'cultural_centre') return 'Cultural Center';

    if (tags.leisure === 'botanical_garden' || tags['garden:type'] === 'botanical') return 'Botanical Garden';
    if (tags['garden:type'] === 'rose') return 'Rose Garden';
    if (tags['garden:type'] === 'japanese') return 'Japanese Garden';
    if (tags['garden:type'] === 'herb') return 'Herb Garden';
    if (tags['garden:type'] === 'sculpture') return 'Sculpture Garden';
    if (tags.leisure === 'garden' && tags['garden:type']) return 'Specialty Garden';

    if (tags.tourism === 'zoo') return 'Zoo';
    if (tags.tourism === 'aquarium') return 'Aquarium';
    if (tags.leisure === 'nature_reserve') return 'Nature Reserve';
    if (tags.amenity === 'visitor_centre' || tags.information === 'visitor_centre') return 'Visitor Center';
    if (tags.leisure === 'wildlife_hide') return 'Wildlife Viewing';

    if (tags.landuse === 'arboretum' || tags.leisure === 'arboretum') return 'Arboretum';

    if (tags.building === 'conservatory') return 'Conservatory';
    if (tags.greenhouse === 'yes' && tags.tourism) return 'Greenhouse & Gardens';

    if (tags.leisure === 'park' && (tags.operator || tags.website || tags.tourism === 'attraction')) return 'Public Garden & Park';

    if (tags.amenity === 'education_centre' &&
        (tags['education:type'] === 'environmental' || tags['education:type'] === 'nature')) return 'Environmental Education Center';

    if (tags.man_made === 'observatory') return 'Observatory';
    if (tags.amenity === 'planetarium') return 'Planetarium';

    if (tags.amenity === 'spa' || tags.leisure === 'spa') return 'Spa & Wellness';
    if (tags.sport === 'yoga' || tags.leisure === 'yoga') return 'Yoga Studio';
    if (tags.sport === 'pilates') return 'Pilates Studio';
    if (tags.leisure === 'dance') return 'Dance Studio';

    if (/artist/.test(tags.craft || '')) return 'Artist Studio';
    if (/pottery/.test(tags.craft || '')) return 'Pottery Studio';
    if (tags.amenity === 'workshop' && /art|craft|pottery/.test(tags['workshop:type'] || '')) return 'Creative Workshop';

    if (tags.historic === 'museum') return 'Historic Museum';
    if (tags.tourism === 'attraction' && tags.historic === 'yes') return 'Historic Site';

    return 'Cultural Organization';
}


const badgeClasses = {
        'Museum': 'type-museum',
        'Historic Museum': 'type-museum',
        'Art Gallery': 'type-gallery',
        'Theatre': 'type-theatre',
        'Arts Center': 'type-arts-centre',
        'Cultural Center': 'type-arts-centre',
        'Community Center': 'type-arts-centre',
        'Exhibition Center': 'type-arts-centre',
        'Library': 'type-library',
        'Visitor Center': 'type-library',

        'Botanical Garden': 'type-garden',
        'Rose Garden': 'type-garden',
        'Japanese Garden': 'type-garden',
        'Herb Garden': 'type-garden',
        'Sculpture Garden': 'type-garden',
        'Specialty Garden': 'type-garden',
        'Arboretum': 'type-garden',
        'Conservatory': 'type-garden',
        'Greenhouse & Gardens': 'type-garden',
        'Public Garden & Park': 'type-outdoor',

        'Zoo': 'type-outdoor',
        'Aquarium': 'type-outdoor',
        'Nature Reserve': 'type-outdoor',
        'Wildlife Viewing': 'type-outdoor',
        'Environmental Education Center': 'type-outdoor',

        'Observatory': 'type-museum',
        'Planetarium': 'type-museum',

        'Spa & Wellness': 'type-wellness',
        'Yoga Studio': 'type-wellness',
        'Pilates Studio': 'type-wellness',
        'Dance Studio': 'type-wellness',

        'Artist Studio': 'type-workshop',
        'Pottery Studio': 'type-workshop',
        'Creative Workshop': 'type-workshop',

        'Historic Site': 'type-historic',
        'Cinema': 'type-theatre',
        'Performance Venue': 'type-theatre'
};

function isExcluded(tags) {
    if (tags.amenity === 'library' && tags['library:type'] === 'academic') return true;
    if (tags.shop && !shopTypes.has(tags.shop)) return true;
    return tags.leisure === 'nature_reserve' && tags.visitor_centre !== 'yes';
}

function webUrl(value, base) {
    try {
        const url = base ? new URL(value, base) : new URL(value);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
        return url;
    } catch {
        return null;
    }
}

function extractWebUrl(...values) {
    for (const value of values) {
        if (typeof value !== 'string') continue;
        for (const candidate of value.trim().split(/;\s*(?=https?:\/\/|www\.)/i)) {
            const text = candidate.trim();
            if (!text || /\s/.test(text)) continue;
            let url = webUrl(text);
            if (!url && /^(?:\/\/)?[^/:]*\.[^/:]+(?::\d+)?(?:[/?#]|$)/.test(text)) {
                url = webUrl(text.startsWith('//') ? `https:${text}` : `https://${text}`);
            }
            if (url?.hostname.includes('.')) return url.href;
        }
    }
    return '';
}

function extractWebsite(tags) {
    return extractWebUrl(tags.website, tags['contact:website'], tags.url, tags['contact:url']);
}

function cleanEmail(value) {
    if (typeof value !== 'string') return '';
    const address = value.trim();
    return /^[a-z0-9._%+'-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i.test(address)
        && !address.includes('..') ? address : '';
}

function extractEmail(tags) {
    for (const value of [tags.email, tags['contact:email']]) {
        if (typeof value !== 'string') continue;
        const email = value.replace(/^mailto:/i, '').split(/[;,]/).map(cleanEmail).find(Boolean);
        if (email) return email;
    }
    return '';
}

function extractPhone(tags) {
    for (const value of [tags.phone, tags['contact:phone'], tags['phone:US'], tags['contact:mobile'], tags.mobile]) {
        if (typeof value !== 'string') continue;
        const phone = value.trim().split(';')[0];
        if (phone.replace(/\D/g, '').length >= 5) return phone;
    }
    return '';
}

function extractAddress(tags) {
    const street = tags['addr:street'] || tags['addr:place'];
    const line = [tags['addr:housenumber'], street].filter(Boolean).join(' ');
    return tags['addr:full'] || [line, tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
        tags['addr:state'] || tags['addr:province'], tags['addr:postcode'], tags['addr:country']].filter(Boolean).join(', ');
}

const contactWords = /\b(?:contacts?|contact[eo]|contactez|kontakt[ea]?|kontak|contato|contatti|contattaci|contacter|nous joindre|kapcsolat|iletişim|iletisim|yhteystiedot|reach us|get in touch|connect with us|enquir(?:y|ies)|inquir(?:y|ies))\b|お問い合わせ|お問合せ|聯絡|联系|문의|연락|اتصل بنا|تواصل معنا|контакты|контакти|связаться|επικοινωνία|संपर्क/iu;
const specificContact = /\b(?:press|media|privacy|webmaster|jobs|careers|legal|staff|donat(?:e|ion|ions))\b/i;
const nonContact = /\bcontact (?:lens(?:es)?|sport|tracing)\b/i;

function readableText(value) {
    try {
        value = decodeURIComponent(value);
    } catch {
        // a malformed percent escape shouldn't discard the rest of the page
    }
    return value.normalize('NFC').replace(/[-_/]+/g, ' ').trim();
}

function hostnameMatches(first, second) {
    const a = first.toLowerCase().replace(/^www\./, '');
    const b = second.toLowerCase().replace(/^www\./, '');
    return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function getEmailCandidate(value, pageUrl, score) {
    const email = cleanEmail(value);
    if (!email) return null;
    const [inbox, domain] = email.toLowerCase().split('@');
    if (/^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|abuse|webmaster|postmaster|example|test)(?:[+._-]|$)/.test(inbox)
        || /^(?:example\.(?:com|org|net)|domain\.com|email\.com|sentry\.io)$/.test(domain)
        || /\.(?:png|svg|jpe?g|webp|gif)$/.test(domain)) return null;

    if (hostnameMatches(domain, pageUrl.hostname)) score += 4;
    if (/^(?:info|hello|contact|office|enquiries|inquiries|reception|bonjour|hola|kontakt|general)(?:[+._-]|$)/.test(inbox)) score += 4;
    if (specificContact.test(readableText(inbox))) score -= 8;
    return { email, score };
}

function extractPageContacts(html, pageUrl, isContactPage = false) {
    const template = document.createElement('template');
    template.innerHTML = html;
    // keep the markup in a template so scripts and page resources never load
    const content = template.content;
    const page = new URL(pageUrl);
    const base = webUrl(content.querySelector('base[href]')?.getAttribute('href') || pageUrl, pageUrl) || page;
    let contact = null;
    let bestEmail = null;
    const considerEmail = (value, score) => {
        const candidate = getEmailCandidate(value, page, score);
        if (candidate && (!bestEmail || candidate.score > bestEmail.score)) bestEmail = candidate;
    };

    for (const link of content.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href').trim();
        const label = readableText([link.textContent, link.getAttribute('aria-label'), link.title].filter(Boolean).join(' '));
        if (/^mailto:/i.test(href)) {
            const recipients = href.slice(7).split('?')[0];
            try {
                for (const email of decodeURIComponent(recipients).split(/[,;]/)) {
                    considerEmail(email, 7 + (isContactPage ? 2 : 0) - (specificContact.test(label) ? 6 : 0));
                }
            } catch {
                // some sites have broken mailto encoding
            }
            continue;
        }

        if (!href) continue;
        const url = webUrl(href, base.href);
        if (!url) continue;
        const samePage = url.pathname === page.pathname && url.search === page.search && url.origin === page.origin;
        if (samePage && !contactWords.test(readableText(url.hash))) continue;
        const path = readableText(`${url.pathname} ${url.search} ${url.hash}`);
        const labelMatches = contactWords.test(label);
        const pathMatches = contactWords.test(path);
        const sameSite = hostnameMatches(url.hostname, page.hostname);
        if ((!labelMatches && !(sameSite && pathMatches)) || nonContact.test(label) || nonContact.test(path)
            || /\.(?:pdf|docx?|jpe?g|png)(?:$|[?#])/i.test(url.href)) continue;

        const score = (labelMatches ? 6 : 0) + (sameSite ? 4 : 0) + (pathMatches ? 3 : 0)
            - (specificContact.test(`${label} ${path}`) ? 8 : 0);
        if (!contact || score > contact.score) contact = { url: url.href, score, follow: sameSite && !samePage };
    }

    const scope = isContactPage ? content : content.querySelector('footer, [role="contentinfo"], .footer, #footer');
    if (scope) {
        for (const element of scope.querySelectorAll('script, style, noscript, [hidden]')) element.remove();
        const text = scope.textContent.replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
        for (const email of text.match(/[a-z0-9._%+'-]+@(?:[a-z0-9-]+\.)+[a-z0-9-]{2,}/gi) || []) {
            const domain = email.split('@')[1];
            if (isContactPage || hostnameMatches(domain, page.hostname)) considerEmail(email, isContactPage ? 5 : 2);
        }
    }

    return { contact, bestEmail };
}

async function loadWebsite(url, signal) {
    const data = await fetchJson(`https://allorigins.hexlet.app/get?url=${encodeURIComponent(url)}`, {
        signal, credentials: 'omit'
    }, 5500);

    const status = data?.status?.http_code;
    const contentType = data?.status?.content_type;
    if (typeof data?.contents !== 'string' || !data.contents.trim() || data.contents.length > 2000000
        || (typeof contentType === 'string' && !/\b(?:html|xhtml)\b/i.test(contentType))
        || (status != null && !(status >= 200 && status < 300))) {
        throw new Error('The website returned an unreadable page.');
    }
    return { html: data.contents, url: webUrl(data.status?.url || url)?.href || url };
}

async function findWebsiteContact(org, signal) {
    const homepage = new URL(org.website);
    homepage.hash = '';
    const mappedContact = webUrl(org.contactPage);
    const mappedContactOnSite = mappedContact && hostnameMatches(homepage.hostname, mappedContact.hostname);
    const key = `${homepage.href}\n${org.email || ''}\n${mappedContact?.href || ''}`;
    const cached = readFromCache(contactCache, key);
    if (cached) return cached;

    const lookupUrl = !org.email && mappedContactOnSite ? mappedContact.href : homepage.href;
    let page;
    try {
        page = await loadWebsite(lookupUrl, signal);
    } catch (error) {
        if (lookupUrl === homepage.href || signal.aborted) throw error;
        page = await loadWebsite(homepage.href, signal);
    }
    const { contact, bestEmail } = extractPageContacts(page.html, page.url,
        lookupUrl === mappedContact?.href && page.url !== homepage.href || contactWords.test(readableText(new URL(page.url).pathname)));
    const contactPage = mappedContact?.href || contact?.url || '';
    let email = bestEmail;

    if (!org.email && !mappedContact && contact?.follow && (!email || email.score < 14) && !signal.aborted) {
        try {
            const contactDoc = await loadWebsite(contact.url, signal);
            const candidate = extractPageContacts(contactDoc.html, contactDoc.url, true).bestEmail;
            if (candidate && (!email || candidate.score >= email.score)) email = candidate;
        } catch {
            // the homepage still gives us a link if the contact page won't load
        }
    }

    const details = { email: email?.email || '', contactPage };
    if (!signal.aborted) saveToCache(contactCache, key, details, 30, 500);
    return details;
}

async function processContactPagesFast(organizations, signal) {
    const jobs = new Map();
    for (const org of organizations) {
        if (!org.website || (org.email && org.contactPage)) continue;
        const key = JSON.stringify([org.website, org.email, org.contactPage]);
        if (!jobs.has(key)) jobs.set(key, []);
        jobs.get(key).push(org);
    }
    if (!jobs.size) return;

    const queue = jobs.values();
    let finished = 0;
    let failures = 0;
    const updateStatus = () => {
        elements.contactStatus.textContent = finished < jobs.size
            ? `Checking websites for contact details (${finished} of ${jobs.size})…`
            : failures ? 'Website checks finished. Some pages could not be reached.' : '';
    };
    updateStatus();

    async function checkNextWebsite() {
        for (const group of queue) {
            if (signal.aborted) return;
            try {
                const details = await findWebsiteContact(group[0], signal);
                if (signal.aborted) return;
                for (const org of group) {
                    if ((!org.email && details.email) || (!org.contactPage && details.contactPage)) {
                        org.email ||= details.email;
                        org.contactPage ||= details.contactPage;
                        renderContactCell(org);
                    }
                }
            } catch {
                failures++;
            }
            if (signal.aborted) return;
            finished++;
            updateStatus();
        }
    }

    await Promise.all(Array.from({ length: Math.min(jobs.size, 5) }, checkNextWebsite));
    if (!signal.aborted && currentSortColumn === 'contact') renderSortedResults();
}
const resultRows = new WeakMap();

function displayResults(organizations) {
    currentResults = organizations;
    currentSortColumn = null;
    currentSortDirection = 'asc';
    updateSortIndicators();
    elements.resultsCount.textContent = `${organizations.length} organization${organizations.length === 1 ? '' : 's'} found`;

    if (!organizations.length) {
        showError('No cultural organizations found in this area. Try a larger search radius or a different location.');
        return;
    }

    elements.resultsTbody.replaceChildren(...organizations.map(createResultRow));
    elements.tableContainer.style.display = 'block';
    elements.downloadCsvBtn.disabled = false;
}

function createLink(url, label, external = false) {
    const link = document.createElement('a');
    link.href = url;
    link.textContent = label;
    link.className = 'table-link';
    if (external) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
    }
    return link;
}

function createResultRow(org) {
    const row = document.createElement('tr');
    const name = document.createElement('td');
    name.textContent = org.name;
    if (org.address) {
        const address = document.createElement('span');
        address.className = 'result-address';
        address.textContent = org.address;
        name.appendChild(address);
    }

    const website = document.createElement('td');
    if (org.website) website.appendChild(createLink(org.website, 'Visit Website', true));
    else website.textContent = '—';

    const contact = document.createElement('td');
    const type = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `type-badge ${badgeClasses[org.type] || 'type-other'}`;
    badge.textContent = org.type;
    type.appendChild(badge);
    row.append(name, website, contact, type);

    resultRows.set(org, { row, contact });
    renderContactCell(org);
    return row;
}

function renderContactCell(org) {
    const { contact } = resultRows.get(org);
    const links = [];
    if (org.email) links.push(createLink(`mailto:${encodeURIComponent(org.email).replace('%40', '@')}`, org.email));
    if (org.contactPage) links.push(createLink(org.contactPage, 'Contact Page', true));
    if (org.phone) {
        const extension = /(?:ext\.?|x|#)\s*(\d+)$/i.exec(org.phone);
        const number = org.phone.slice(0, extension?.index ?? org.phone.length).replace(/[^\d+]/g, '');
        links.push(createLink(`tel:${number}${extension ? `;ext=${extension[1]}` : ''}`, org.phone));
    }
    contact.className = 'contact-links';
    contact.replaceChildren(...(links.length ? links : ['—']));
}

function handleSort(column) {
    currentSortDirection = currentSortColumn === column && currentSortDirection === 'asc' ? 'desc' : 'asc';
    currentSortColumn = column;
    renderSortedResults();
}

function renderSortedResults() {
    const sortValue = org => currentSortColumn === 'contact'
        ? org.email || org.contactPage || org.phone
        : org[currentSortColumn];

    currentResults.sort((a, b) => {
        const first = sortValue(a);
        const second = sortValue(b);
        if (!first || !second) return Number(!first) - Number(!second);
        return first.localeCompare(second) * (currentSortDirection === 'asc' ? 1 : -1);
    });
    updateSortIndicators();
    elements.resultsTbody.replaceChildren(...currentResults.map(org => resultRows.get(org).row));
}

function updateSortIndicators() {
    for (const header of document.querySelectorAll('.sortable')) {
        const active = header.dataset.column === currentSortColumn;
        const direction = active ? currentSortDirection : '';
        header.querySelector('.sort-indicator').textContent = direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕';
        if (active) header.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
        else header.removeAttribute('aria-sort');
    }
}

function downloadCsv() {
    if (!currentResults.length) return;

    const header = 'Organization Name,Website,Email,Phone,Contact Page,Type,Address';
    const rows = currentResults.map(org =>
        [org.name, org.website, org.email, org.phone, org.contactPage, org.type, org.address].map(escapeCsv).join(',')
    );
    const csv = [header, ...rows].join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `cultural_organizations_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsv(value) {
    let text = String(value ?? '');
    // keep imported map data from being interpreted as spreadsheet formulas
    if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function showLoading(message = 'Finding location…') {
    currentResults = [];
    elements.resultsTbody.replaceChildren();
    elements.resultsSection.style.display = 'block';
    elements.resultsCount.textContent = 'Searching…';
    elements.resultsLocation.textContent = '';
    elements.contactStatus.textContent = '';
    elements.downloadCsvBtn.disabled = true;
    elements.loadingContainer.style.display = 'flex';
    elements.tableContainer.style.display = 'none';
    elements.errorMessage.style.display = 'none';
    elements.searchBtn.disabled = true;
    elements.searchBtn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Searching…';
    updateLoadingMessage(message);
}

function hideLoading() {
    elements.loadingContainer.style.display = 'none';
    elements.searchBtn.disabled = false;
    elements.searchBtn.innerHTML = '<i class="fas fa-search" aria-hidden="true"></i> <span>Discover Cultural Partners</span>';
}

function updateLoadingMessage(message) {
    const loadingText = elements?.loadingContainer.querySelector('.loading-text');
    if (loadingText) loadingText.textContent = message;
}

function showError(message) {
    elements.resultsSection.style.display = 'block';
    if (!currentResults.length) elements.resultsCount.textContent = '0 organizations found';
    elements.errorMessage.querySelector('span').textContent = message;
    elements.errorMessage.style.display = 'flex';
}
