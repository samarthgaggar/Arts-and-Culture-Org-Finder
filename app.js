let currentResults = [];
let currentSortColumn = null;
let currentSortDirection = 'asc';
let elements = {};
let searchInProgress = false;
let searchVersion = 0;
let lastGeocodeRequest = 0;
const geocodeCache = new Map();

// Keep a slow map service from leaving the search button disabled forever.
async function fetchJson(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        if (!response.ok) throw new Error(`Could not reach the service (HTTP ${response.status}). Please try again shortly.`);
        return await response.json();
    } catch (error) {
        if (error.name === 'AbortError') throw new Error('The request timed out. Please try again or use a smaller radius.');
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

// Initialize app
document.addEventListener('DOMContentLoaded', () => {
    console.log('DOM loaded, initializing...');
    initializeApp();
});

function initializeApp() {
    console.log('Getting elements...');
    
    // Get DOM elements
    elements.locationInput = document.getElementById('location-input');
    elements.searchBtn = document.getElementById('search-btn');
    elements.radiusSlider = document.getElementById('radius-slider');
    elements.radiusDisplay = document.getElementById('radius-display');
    elements.resultsSection = document.getElementById('results-section');
    elements.loadingContainer = document.getElementById('loading-container');
    elements.errorMessage = document.getElementById('error-message');
    elements.tableContainer = document.getElementById('table-container');
    elements.resultsTbody = document.getElementById('results-tbody');
    elements.resultsCount = document.getElementById('results-count');
    elements.downloadCsvBtn = document.getElementById('download-csv');

    console.log('Elements found:', {
        searchBtn: !!elements.searchBtn,
        locationInput: !!elements.locationInput,
        radiusSlider: !!elements.radiusSlider
    });

    setupEventListeners();
    setupSortableHeaders();
    updateRadiusDisplay();
    
    console.log('App initialized successfully');
}

function setupEventListeners() {
    // Search button
    if (elements.searchBtn) {
        console.log('Setting up search button listener');
        elements.searchBtn.addEventListener('click', function(e) {
            console.log('Search button clicked');
            e.preventDefault();
            handleSearch();
        });
    }
    
    // Enter key on location input
    if (elements.locationInput) {
        elements.locationInput.addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                console.log('Enter key pressed');
                e.preventDefault();
                handleSearch();
            }
        });
    }

    // Radius slider
    if (elements.radiusSlider) {
        elements.radiusSlider.addEventListener('input', updateRadiusDisplay);
        elements.radiusSlider.addEventListener('change', updateRadiusDisplay);
    }

    // Download CSV button
    if (elements.downloadCsvBtn) {
        elements.downloadCsvBtn.addEventListener('click', downloadCsv);
    }
}

function setupSortableHeaders() {
    document.querySelectorAll('.sortable').forEach(header => {
        header.addEventListener('click', () => handleSort(header.dataset.column));
    });
}

function updateRadiusDisplay() {
    if (elements.radiusSlider && elements.radiusDisplay) {
        const value = elements.radiusSlider.value;
        elements.radiusDisplay.textContent = `${value} km`;
    }
}

async function handleSearch() {
    if (searchInProgress) return;
    console.log('handleSearch called');
    
    const location = elements.locationInput?.value?.trim();
    console.log('Location input:', location);
    
    if (!location) {
        console.log('No location provided');
        showError('Please enter a location to search.');
        return;
    }

    searchInProgress = true;
    const version = ++searchVersion;
    try {
        showLoading('Finding location...');
        hideError();
        
        console.log('Starting geocoding...');
        const coords = await geocodeLocation(location);
        console.log('Location found:', coords);
        
        updateLoadingMessage('Searching for cultural, wellness, and nature organizations...');
        const radius = parseInt(elements.radiusSlider?.value || 25) * 1000;
        console.log('Search radius:', radius);
        
        const organizations = await searchCulturalOrganizations(coords, radius);
        console.log(`Found ${organizations.length} organizations`);
        
        currentResults = organizations;
        displayResults(currentResults);
        // Show the useful part first; contact-page checks can finish later.
        void processContactPagesFast(organizations, version).catch(error => {
            console.warn('Contact lookup failed:', error.message);
        });
        
    } catch (error) {
        console.error('Search error:', error);
        showError(error.message || 'Search failed. Please try again.');
    } finally {
        searchInProgress = false;
        hideLoading();
    }
}

async function geocodeLocation(location) {
    const key = location.toLowerCase().trim();
    if (geocodeCache.has(key)) return geocodeCache.get(key);

    // Nominatim asks clients to stay under one request per second.
    const waitMs = 1000 - (Date.now() - lastGeocodeRequest);
    if (waitMs > 0) await sleep(waitMs);

    lastGeocodeRequest = Date.now();
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(location)}&limit=1`;
    const data = await fetchJson(url);
    if (!Array.isArray(data) || data.length === 0) {
        throw new Error('Location not found. Please try a city, state, or more complete address.');
    }
    const coords = {
        lat: Number(data[0].lat),
        lon: Number(data[0].lon),
        display_name: data[0].display_name
    };
    if (!Number.isFinite(coords.lat) || !Number.isFinite(coords.lon)) {
        throw new Error('The location service returned invalid coordinates. Please try again.');
    }
    geocodeCache.set(key, coords);
    return coords;
}

// Fast contact page finder using CORS proxy
async function findContactPageFast(website) {
    if (!website) return '';
    
    const baseUrl = website.startsWith('http') ? website : `https://${website}`;
    
    try {
        // Use AllOrigins CORS proxy to fetch the page content
        const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(baseUrl)}`;
        
        const data = await fetchJson(proxyUrl, {}, 4000);
        const htmlContent = data.contents;
        
        if (!htmlContent) {
            throw new Error('No content received');
        }
        
        // Parse HTML and find contact links
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlContent, 'text/html');
        
        // Look for contact links with various strategies
        const contactUrl = findContactLinkInHTML(doc, baseUrl);
        
        return contactUrl;
        
    } catch (error) {
        console.warn('Error fetching contact page for', website, ':', error.message);
        return '';
    }
}

// Smart contact link finder in HTML
function findContactLinkInHTML(doc, baseUrl) {
    try {
        const urlObj = new URL(baseUrl);
        const domain = urlObj.origin;
        
        // Strategy 1: Look for navigation links with contact keywords
        const navSelectors = [
            'nav a', 'header a', '.menu a', '.navigation a', 
            '.navbar a', '.nav a', '.main-nav a', '.primary-nav a'
        ];
        
        for (const selector of navSelectors) {
            const links = doc.querySelectorAll(selector);
            for (const link of links) {
                const text = link.textContent?.trim().toLowerCase() || '';
                const href = link.getAttribute('href');
                
                if (!href) continue;
                
                // Check for contact-related text
                if (text.includes('contact') || text.includes('reach') || 
                    text.includes('touch') || text.includes('connect')) {
                    
                    const fullUrl = makeAbsoluteUrl(href, domain);
                    if (fullUrl && isValidContactUrl(fullUrl, text)) {
                        return fullUrl;
                    }
                }
            }
        }
        
        // Strategy 2: Look for any links with contact in href
        const allLinks = doc.querySelectorAll('a[href*="contact"], a[href*="Contact"]');
        for (const link of allLinks) {
            const href = link.getAttribute('href');
            const text = link.textContent?.trim().toLowerCase() || '';
            
            if (href) {
                const fullUrl = makeAbsoluteUrl(href, domain);
                if (fullUrl && isValidContactUrl(fullUrl, text)) {
                    return fullUrl;
                }
            }
        }
        
        // Strategy 3: Look for footer contact links
        const footerSelectors = ['footer a', '.footer a', '.site-footer a'];
        for (const selector of footerSelectors) {
            const links = doc.querySelectorAll(selector);
            for (const link of links) {
                const text = link.textContent?.trim().toLowerCase() || '';
                const href = link.getAttribute('href');
                
                if (!href) continue;
                
                if (text.includes('contact')) {
                    const fullUrl = makeAbsoluteUrl(href, domain);
                    if (fullUrl && isValidContactUrl(fullUrl, text)) {
                        return fullUrl;
                    }
                }
            }
        }
        
        return '';
        
    } catch (error) {
        console.warn('Error parsing HTML for contact links:', error);
        return '';
    }
}

// Convert relative URLs to absolute URLs
function makeAbsoluteUrl(href, domain) {
    try {
        if (href.startsWith('http')) {
            return href;
        } else if (href.startsWith('/')) {
            return domain + href;
        } else if (href.startsWith('./')) {
            return domain + '/' + href.substring(2);
        } else if (!href.startsWith('#') && !href.startsWith('mailto:') && !href.startsWith('tel:')) {
            return domain + '/' + href;
        }
        return '';
    } catch (error) {
        return '';
    }
}

// Validate if this looks like a real contact URL
function isValidContactUrl(url, linkText) {
    try {
        const urlObj = new URL(url);
        const path = urlObj.pathname.toLowerCase();
        const text = linkText.toLowerCase();
        
        // Exclude non-contact links
        if (text.includes('contractor') || text.includes('contracts') || 
            text.includes('contact lens') || text.includes('contact sport')) {
            return false;
        }
        
        // Must contain contact-related terms
        return path.includes('contact') || text.includes('contact') || 
               text.includes('reach') || text.includes('touch') || text.includes('connect');
               
    } catch {
        return false;
    }
}

// Do this after the table is visible so a few slow websites do not hold up a search.
async function processContactPagesFast(organizations, version = searchVersion) {
    const orgsWithWebsites = organizations.filter(org => org.website && !org.email && !org.contactPage);
    
    if (orgsWithWebsites.length === 0) {
        return organizations;
    }
    
    console.log(`Finding contact pages for ${orgsWithWebsites.length} organizations...`);
    const batchSize = 8;
    
    for (let i = 0; i < orgsWithWebsites.length; i += batchSize) {
        if (version !== searchVersion) return organizations;
        const batch = orgsWithWebsites.slice(i, i + batchSize);
        
        await Promise.allSettled(batch.map(async (org) => {
            try {
                const contactPage = await findContactPageFast(org.website);
                if (contactPage) {
                    org.contactPage = contactPage;
                    console.log(`Found contact page for ${org.name}: ${contactPage}`);
                }
            } catch (error) {
                console.warn(`Failed to find contact for ${org.name}:`, error.message);
            }
        }));
        
        if (version !== searchVersion) return organizations;
        if (currentSortColumn) {
            renderSortedResults(currentSortColumn);
        } else {
            updateTableBody(currentResults);
        }
        
        if (i + batchSize < orgsWithWebsites.length) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
    
    return organizations;
}

async function searchCulturalOrganizations(coords, radiusMeters) {
    const query = `
        [out:json][timeout:30];
        (
            // nwr includes nodes, ways, and relations, so venues mapped as areas still show up.
            nwr["shop"~"^(art|craft|musical_instrument|music|books|antiques)$"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"~"^(cinema|music_venue|concert_hall|events_venue)$"](around:${radiusMeters},${coords.lat},${coords.lon});
            // Museums and galleries
            nwr["tourism"="museum"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["tourism"="gallery"](around:${radiusMeters},${coords.lat},${coords.lon});

            // Arts and cultural centers
            nwr["amenity"="arts_centre"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="theatre"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="library"]["library:type"!="academic"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="community_centre"](around:${radiusMeters},${coords.lat},${coords.lon});

            // Botanical gardens and specialized gardens
            nwr["leisure"="botanical_garden"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["garden:type"="botanical"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["garden:type"="rose"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["garden:type"="japanese"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["garden:type"="herb"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["garden:type"="sculpture"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="garden"]["garden:type"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Nature centers and wildlife facilities
            nwr["tourism"="zoo"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["tourism"="aquarium"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="nature_reserve"]["visitor_centre"="yes"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="visitor_centre"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["information"="visitor_centre"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="wildlife_hide"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Arboretums and tree collections
            nwr["landuse"="arboretum"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="arboretum"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Conservatories and greenhouses
            nwr["building"="conservatory"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["greenhouse"="yes"]["tourism"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Managed parks with facilities
            nwr["leisure"="park"]["operator"]["website"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="park"]["tourism"="attraction"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Environmental education centers
            nwr["amenity"="education_centre"]["education:type"="environmental"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="education_centre"]["education:type"="nature"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Observatory and planetarium
            nwr["man_made"="observatory"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="planetarium"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Health and wellness
            nwr["leisure"="spa"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="spa"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="yoga"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["sport"="yoga"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["sport"="pilates"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["leisure"="dance"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Cultural facilities
            nwr["amenity"="cultural_centre"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="exhibition_centre"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Historic sites
            nwr["historic"="museum"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["tourism"="attraction"]["historic"="yes"](around:${radiusMeters},${coords.lat},${coords.lon});
            
            // Creative spaces
            nwr["craft"~"pottery|artist"](around:${radiusMeters},${coords.lat},${coords.lon});
            nwr["amenity"="workshop"]["workshop:type"~"art|craft|pottery"](around:${radiusMeters},${coords.lat},${coords.lon});
        );
        out center tags;
    `;
    
    const endpoints = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter'
    ];
    let data;
    let lastError;

    for (const endpoint of endpoints) {
        try {
            data = await fetchJson(endpoint, {
                method: 'POST',
                body: 'data=' + encodeURIComponent(query),
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
            }, 40000);
            if (data.remark || !Array.isArray(data.elements)) {
                throw new Error('The places service could not complete this search. Try a smaller radius.');
            }
            break;
        } catch (error) {
            lastError = error;
            data = null;
            updateLoadingMessage('Trying another places service...');
        }
    }
    if (!data) throw lastError;

    const organizations = [];
    const seen = new Set();

    data.elements.forEach(element => {
        if (!element.tags?.name) return;

        const { tags } = element;
        const name = tags.name;
        const key = name.toLowerCase().trim();
        if (seen.has(key) || isExcluded(tags, name)) return;

        seen.add(key);
        organizations.push({
            name,
            type: getOrgType(tags),
            website: extractWebsite(tags),
            email: extractEmail(tags),
            phone: extractPhone(tags),
            contactPage: '',
            address: extractAddress(tags),
            lat: element.lat ?? element.center?.lat,
            lon: element.lon ?? element.center?.lon
        });
    });

    return organizations;
}

function isExcluded(tags, name) {
    const excludedAmenities = [
        'university', 'college', 'school', 'kindergarten', 'music_school',
        'conference_centre', 'shop', 'marketplace', 'supermarket', 'mall',
        'dojo'
    ];

    const excludedWords = [
        'university', 'college', 'school', 'academy', 'institute', 'campus',
        'student'
    ];

    if (excludedAmenities.includes(tags.amenity)) return true;

    if (tags.shop && !['art', 'craft', 'musical_instrument', 'music', 'books', 'antiques'].includes(tags.shop)) return true;

    if (tags.building === 'university' || tags.building === 'college') return true;

    const nameLower = name.toLowerCase();
    if (excludedWords.some(word => new RegExp(`\\b${word}\\b`).test(nameLower))) return true;

    if (tags.amenity === 'library' && tags['library:type'] === 'academic') return true;

    if (tags.leisure === 'park' && !tags.operator && !tags.website && !tags.tourism) return true;
    
    if (tags.leisure === 'nature_reserve' && tags.visitor_centre !== 'yes') return true;

    if (tags.amenity === 'nightclub' || tags.amenity === 'bar' || tags.amenity === 'pub') return true;

    if (tags.leisure === 'botanical_garden' || tags.leisure === 'garden' || 
        tags.leisure === 'arboretum' || tags.landuse === 'arboretum' ||
        tags['garden:type'] || tags.building === 'conservatory' ||
        tags.man_made === 'observatory' || tags.amenity === 'planetarium') return false;

    return false;
}

function getOrgType(tags) {
    if (tags.shop) return ({art: 'Art Store', craft: 'Craft Store', musical_instrument: 'Music Store', music: 'Music Store', books: 'Bookstore', antiques: 'Antiques Store'})[tags.shop] || 'Cultural Store';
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
    
    // Botanical gardens and specialized gardens
    if (tags.leisure === 'botanical_garden' || tags['garden:type'] === 'botanical') return 'Botanical Garden';
    if (tags['garden:type'] === 'rose') return 'Rose Garden';
    if (tags['garden:type'] === 'japanese') return 'Japanese Garden';
    if (tags['garden:type'] === 'herb') return 'Herb Garden';
    if (tags['garden:type'] === 'sculpture') return 'Sculpture Garden';
    if (tags.leisure === 'garden' && tags['garden:type']) return 'Specialty Garden';
    
    // Nature and wildlife
    if (tags.tourism === 'zoo') return 'Zoo';
    if (tags.tourism === 'aquarium') return 'Aquarium';
    if (tags.leisure === 'nature_reserve') return 'Nature Reserve';
    if (tags.amenity === 'visitor_centre' || tags.information === 'visitor_centre') return 'Visitor Center';
    if (tags.leisure === 'wildlife_hide') return 'Wildlife Viewing';
    
    // Arboretums and tree collections
    if (tags.landuse === 'arboretum' || tags.leisure === 'arboretum') return 'Arboretum';
    
    // Conservatories and greenhouses
    if (tags.building === 'conservatory') return 'Conservatory';
    if (tags.greenhouse === 'yes' && tags.tourism) return 'Greenhouse & Gardens';
    
    // Managed parks
    if (tags.leisure === 'park' && (tags.operator || tags.website || tags.tourism === 'attraction')) return 'Public Garden & Park';
    
    // Educational centers
    if (tags.amenity === 'education_centre' && 
        (tags['education:type'] === 'environmental' || tags['education:type'] === 'nature')) return 'Environmental Education Center';
    
    // Observatory and planetarium
    if (tags.man_made === 'observatory') return 'Observatory';
    if (tags.amenity === 'planetarium') return 'Planetarium';
    
    // Health and wellness
    if (tags.amenity === 'spa' || tags.leisure === 'spa') return 'Spa & Wellness';
    if (tags.sport === 'yoga' || tags.leisure === 'yoga') return 'Yoga Studio';
    if (tags.sport === 'pilates') return 'Pilates Studio';
    if (tags.leisure === 'dance') return 'Dance Studio';
    
    // Creative spaces
    if (tags.craft === 'artist') return 'Artist Studio';
    if (tags.craft === 'pottery') return 'Pottery Studio';
    if (tags.amenity === 'workshop') return 'Creative Workshop';
    
    // Historic
    if (tags.historic === 'museum') return 'Historic Museum';
    if (tags.tourism === 'attraction' && tags.historic === 'yes') return 'Historic Site';
    
    return 'Cultural Organization';
}

function extractWebsite(tags) {
    return tags.website || tags['contact:website'] || tags.url || tags['contact:url'] || '';
}

function extractEmail(tags) {
    return tags.email || tags['contact:email'] || '';
}

function extractPhone(tags) {
    return tags.phone || tags['contact:phone'] || tags['phone:US'] || tags['contact:mobile'] || '';
}

function extractAddress(tags) {
    const parts = [];
    if (tags['addr:housenumber']) parts.push(tags['addr:housenumber']);
    if (tags['addr:street']) parts.push(tags['addr:street']);
    if (tags['addr:city']) parts.push(tags['addr:city']);
    if (tags['addr:state']) parts.push(tags['addr:state']);
    if (tags['addr:postcode']) parts.push(tags['addr:postcode']);
    
    return parts.join(', ') || tags['addr:full'] || '';
}

function displayResults(organizations) {
    console.log('Displaying results:', organizations.length);
    
    elements.resultsSection.style.display = 'block';
    elements.resultsCount.textContent = `${organizations.length} organization${organizations.length !== 1 ? 's' : ''} found`;
    
    if (organizations.length === 0) {
        elements.tableContainer.style.display = 'none';
        elements.downloadCsvBtn.disabled = true;
        showError('No cultural organizations found in this area. Try expanding your search radius or searching a different location.');
        return;
    }
    
    // Clear previous results
    elements.resultsTbody.innerHTML = '';
    
    // Add each organization to the table
    organizations.forEach(org => {
        const row = document.createElement('tr');
        
        // Name cell
        const nameCell = document.createElement('td');
        nameCell.textContent = org.name;
        row.appendChild(nameCell);
        
        // Website cell
        const websiteCell = document.createElement('td');
        if (org.website) {
            const link = document.createElement('a');
            link.href = org.website.startsWith('http') ? org.website : `https://${org.website}`;
            link.textContent = 'Visit Website';
            link.className = 'table-link';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            websiteCell.appendChild(link);
        } else {
            websiteCell.textContent = '-';
        }
        row.appendChild(websiteCell);

        // Contact cell - prioritized display with verified contact pages
        const contactCell = document.createElement('td');
        if (org.email) {
            const mailLink = document.createElement('a');
            mailLink.href = `mailto:${org.email}`;
            mailLink.textContent = org.email;
            mailLink.className = 'table-link';
            contactCell.appendChild(mailLink);
        } else if (org.contactPage) {
            const contactLink = document.createElement('a');
            contactLink.href = org.contactPage;
            contactLink.textContent = 'Contact Page';
            contactLink.className = 'table-link';
            contactLink.target = '_blank';
            contactLink.rel = 'noopener noreferrer';
            contactCell.appendChild(contactLink);
            
            // Add verified indicator for found contact pages
            const verifiedIcon = document.createElement('i');
            verifiedIcon.className = 'fas fa-check-circle';
            verifiedIcon.style.color = '#10B981';
            verifiedIcon.style.marginLeft = '4px';
            verifiedIcon.style.fontSize = '0.8em';
            verifiedIcon.title = 'Found on website';
            contactCell.appendChild(verifiedIcon);
        } else if (org.phone) {
            const phoneLink = document.createElement('a');
            phoneLink.href = `tel:${org.phone.replace(/[^\d+]/g, '')}`;
            phoneLink.textContent = org.phone;
            phoneLink.className = 'table-link';
            contactCell.appendChild(phoneLink);
        } else {
            contactCell.textContent = '-';
        }
        row.appendChild(contactCell);

        // Type cell
        const typeCell = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = `type-badge ${getBadgeClass(org.type)}`;
        badge.textContent = org.type;
        typeCell.appendChild(badge);
        row.appendChild(typeCell);
        
        elements.resultsTbody.appendChild(row);
    });
    
    elements.tableContainer.style.display = 'block';
    elements.downloadCsvBtn.disabled = false;
    resetSortIndicators();
    

}

function getBadgeClass(type) {
    const map = {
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
        
        // Gardens and nature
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
        
        // Wildlife and nature
        'Zoo': 'type-outdoor',
        'Aquarium': 'type-outdoor',
        'Nature Reserve': 'type-outdoor',
        'Wildlife Viewing': 'type-outdoor',
        'Environmental Education Center': 'type-outdoor',
        
        // Science and astronomy
        'Observatory': 'type-museum',
        'Planetarium': 'type-museum',
        
        // Wellness
        'Spa & Wellness': 'type-wellness',
        'Yoga Studio': 'type-wellness',
        'Pilates Studio': 'type-wellness',
        'Dance Studio': 'type-wellness',
        
        // Creative
        'Artist Studio': 'type-workshop',
        'Pottery Studio': 'type-workshop',
        'Creative Workshop': 'type-workshop',
        
        // Historic
        'Historic Site': 'type-historic'
    };
    return map[type] || 'type-other';
}

function handleSort(column) {
    if (currentSortColumn === column) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        currentSortColumn = column;
        currentSortDirection = 'asc';
    }

    renderSortedResults(column);
}

function renderSortedResults(column) {
    const sorted = [...currentResults].sort((a, b) => {
        let aVal, bVal;

        if (column === 'website') {
            aVal = a.website ? '0' + a.website : '1';
            bVal = b.website ? '0' + b.website : '1';
        } else if (column === 'contact') {
            if (a.email) {
                aVal = '0' + a.email;
            } else if (a.contactPage) {
                aVal = '1' + a.contactPage;
            } else if (a.phone) {
                aVal = '2' + a.phone;
            } else {
                aVal = '3';
            }

            if (b.email) {
                bVal = '0' + b.email;
            } else if (b.contactPage) {
                bVal = '1' + b.contactPage;
            } else if (b.phone) {
                bVal = '2' + b.phone;
            } else {
                bVal = '3';
            }
        } else {
            aVal = String(a[column] || '');
            bVal = String(b[column] || '');
        }

        const comparison = aVal.localeCompare(bVal);
        return currentSortDirection === 'asc' ? comparison : -comparison;
    });

    updateSortIndicators();
    updateTableBody(sorted);
}

function updateTableBody(organizations) {
    elements.resultsTbody.innerHTML = '';
    
    organizations.forEach(org => {
        const row = document.createElement('tr');
        
        const nameCell = document.createElement('td');
        nameCell.textContent = org.name;
        row.appendChild(nameCell);
        
        const websiteCell = document.createElement('td');
        if (org.website) {
            const link = document.createElement('a');
            link.href = org.website.startsWith('http') ? org.website : `https://${org.website}`;
            link.textContent = 'Visit Website';
            link.className = 'table-link';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            websiteCell.appendChild(link);
        } else {
            websiteCell.textContent = '-';
        }
        row.appendChild(websiteCell);
        
        const contactCell = document.createElement('td');
        if (org.email) {
            const mailLink = document.createElement('a');
            mailLink.href = `mailto:${org.email}`;
            mailLink.textContent = org.email;
            mailLink.className = 'table-link';
            contactCell.appendChild(mailLink);
        } else if (org.contactPage) {
            const contactLink = document.createElement('a');
            contactLink.href = org.contactPage;
            contactLink.textContent = 'Contact Page';
            contactLink.className = 'table-link';
            contactLink.target = '_blank';
            contactLink.rel = 'noopener noreferrer';
            contactCell.appendChild(contactLink);
            
            // Add verified indicator
            const verifiedIcon = document.createElement('i');
            verifiedIcon.className = 'fas fa-check-circle';
            verifiedIcon.style.color = '#10B981';
            verifiedIcon.style.marginLeft = '4px';
            verifiedIcon.style.fontSize = '0.8em';
            verifiedIcon.title = 'Found on website';
            contactCell.appendChild(verifiedIcon);
        } else if (org.phone) {
            const phoneLink = document.createElement('a');
            phoneLink.href = `tel:${org.phone.replace(/[^\d+]/g, '')}`;
            phoneLink.textContent = org.phone;
            phoneLink.className = 'table-link';
            contactCell.appendChild(phoneLink);
        } else {
            contactCell.textContent = '-';
        }
        row.appendChild(contactCell);
        
        const typeCell = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = `type-badge ${getBadgeClass(org.type)}`;
        badge.textContent = org.type;
        typeCell.appendChild(badge);
        row.appendChild(typeCell);
        
        elements.resultsTbody.appendChild(row);
    });
    
    elements.resultsCount.textContent = `${organizations.length} organization${organizations.length !== 1 ? 's' : ''} found`;
    currentResults = organizations;
}

function updateSortIndicators() {
    document.querySelectorAll('.sortable').forEach(header => {
        const indicator = header.querySelector('.sort-indicator');
        header.classList.remove('asc', 'desc');
        
        if (header.dataset.column === currentSortColumn) {
            header.classList.add(currentSortDirection);
            indicator.textContent = currentSortDirection === 'asc' ? '↑' : '↓';
        } else {
            indicator.textContent = '↕';
        }
    });
}

function resetSortIndicators() {
    document.querySelectorAll('.sortable').forEach(header => {
        header.classList.remove('asc', 'desc');
        header.querySelector('.sort-indicator').textContent = '↕';
    });
    currentSortColumn = null;
    currentSortDirection = 'asc';
}

function downloadCsv() {
    if (currentResults.length === 0) return;
    
    const headers = ['Organization Name', 'Website', 'Email', 'Phone', 'Contact Page', 'Type', 'Address'];
    const rows = [headers.join(',')];
    
    currentResults.forEach(org => {
        const row = [
            escapeCsv(org.name),
            escapeCsv(org.website),
            escapeCsv(org.email),
            escapeCsv(org.phone),
            escapeCsv(org.contactPage),
            escapeCsv(org.type),
            escapeCsv(org.address)
        ];
        rows.push(row.join(','));
    });
    
    const csv = rows.join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement('a');
    link.href = url;
    link.download = `cultural_organizations_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
    
    URL.revokeObjectURL(url);
}

function escapeCsv(value) {
    if (!value) return '';
    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function showLoading(message = 'Searching...') {
    elements.resultsSection.style.display = 'block';
    currentResults = [];
    elements.resultsCount.textContent = 'Searching…';
    elements.downloadCsvBtn.disabled = true;
    elements.loadingContainer.style.display = 'flex';
    elements.tableContainer.style.display = 'none';
    elements.searchBtn.disabled = true;
    elements.searchBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Searching...';
    updateLoadingMessage(message);
}

function hideLoading() {
    elements.loadingContainer.style.display = 'none';
    elements.searchBtn.disabled = false;
    elements.searchBtn.innerHTML = '<i class="fas fa-search"></i> <span>Discover Cultural Partners</span>';
}

function updateLoadingMessage(message) {
    const loadingText = elements.loadingContainer?.querySelector('.loading-text');
    if (loadingText) {
        loadingText.textContent = message;
    }
}

function showError(message) {
    elements.resultsSection.style.display = 'block';
    if (currentResults.length === 0) elements.resultsCount.textContent = '0 organizations found';
    const errorElement = elements.errorMessage;
    if (errorElement) {
        const messageSpan = errorElement.querySelector('span') || errorElement;
        messageSpan.textContent = message;
        errorElement.style.display = 'flex';
    }
}

function hideError() {
    if (elements.errorMessage) {
        elements.errorMessage.style.display = 'none';
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
