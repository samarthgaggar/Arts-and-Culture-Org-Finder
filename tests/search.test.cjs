const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function app(fetch) {
    function element() {
        return {style: {}, textContent: '', innerHTML: '', disabled: false,
            children: [], appendChild(child) { this.children.push(child); },
            append(...children) { this.children.push(...children); },
            replaceChildren(...children) { this.children = children; },
            querySelector() { return this.message ||= element(); }, addEventListener() {}};
    }
    const context = vm.createContext({fetch, AbortController, URL, URLSearchParams, setTimeout, clearTimeout,
        document: {addEventListener() {}, querySelectorAll() {return [];}, createElement: element}});
    vm.runInContext(fs.readFileSync('app.js', 'utf8'), context);
    const elements = Object.fromEntries(['locationInput', 'searchBtn', 'radiusSlider', 'radiusDisplay',
        'resultsSection', 'loadingContainer', 'errorMessage', 'tableContainer', 'resultsTbody',
        'resultsCount', 'resultsLocation', 'contactStatus', 'downloadCsvBtn'].map(key => [key, element()]));
    elements.resultsSection.style.display = 'none';
    elements.radiusSlider.value = '5';
    elements.locationInput.value = 'Test City';
    context.testElements = elements;
    vm.runInContext('elements = testElements; regionCoverage = {}', context);
    return {context, elements, run: code => vm.runInContext(code, context)};
}
const response = data => ({ok: true, json: async () => data});

test('shows the search state and errors', () => {
    const a = app();
    a.run("showLoading('Finding location...')");
    assert.equal(a.elements.resultsSection.style.display, 'block');
    assert.equal(a.elements.downloadCsvBtn.disabled, true);
    a.run("showError('Network failed'); hideLoading()");
    assert.equal(a.elements.errorMessage.style.display, 'flex');
    assert.equal(a.elements.errorMessage.querySelector().textContent, 'Network failed');
    assert.equal(a.elements.searchBtn.disabled, false);
});

test('keeps cultural shops and venues in the results', () => {
    const a = app();
    for (const expression of [
        "isExcluded({shop:'art', building:'retail'}, 'Local Art Store')",
        "isExcluded({shop:'books'}, 'Bookshop')",
        "isExcluded({amenity:'music_venue'}, 'Symphony Concert Hall')",
        "isExcluded({amenity:'workshop'}, 'Pottery Workshop')"
    ]) assert.equal(a.run(expression), false);
    assert.equal(a.run("isExcluded({shop:'supermarket'}, 'Groceries')"), true);
    assert.equal(a.run("getOrgType({shop:'art'})"), 'Art Store');
});

test('handles missing locations and reuses a location lookup', async () => {
    const empty = app(async () => response([]));
    await assert.rejects(empty.context.geocodeLocation('unknown'), /Location not found/);
    let calls = 0;
    const a = app(async () => { calls++; return response([{lat:'37', lon:'-122'}]); });
    await a.context.geocodeLocation('Test');
    await a.context.geocodeLocation('test');
    assert.equal(calls, 1);
});

test('stops a request that takes too long', async () => {
    const a = app(async (url, {signal}) => ({ok: true, json: () => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {name:'AbortError'})));
    })}));
    await assert.rejects(a.context.fetchJson('test', {}, 10), /timed out/);
});

test('tries the backup server when Overpass serves XML and reads all place types', async () => {
    const requests = [];
    const a = app(async (url, options) => {
        requests.push({url, query: options.body.get('data')});
        if (requests.length === 1) return new Response('<?xml version="1.0"?><html/>');
        return response({elements:[{type:'relation', id:1, center:{lat:37,lon:-122}, tags:{name:'Art Store',shop:'art'}}]});
    });
    const places = await a.context.searchCulturalOrganizations({lat:37,lon:-122}, 5000);
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0].url, requests[1].url);
    assert.match(requests[0].query, /nwr\["name"\]\(around:5000,37,-122\)/);
    assert.match(requests[0].query, /lrs_in\(t\["shop"\]/);
    assert.match(requests[0].query, /out body center/);
    assert.doesNotMatch(requests[0].query, /\b(node|way)\[/);
    assert.equal(places[0].lat, 37);
    assert.equal(places[0].type, 'Art Store');
});

test('does not treat an incomplete search as an empty result', async () => {
    const a = app(async () => response({remark:'runtime error: timeout', elements:[]}));
    await assert.rejects(a.context.searchCulturalOrganizations({lat:37,lon:-122}, 5000), /could not complete/);
});

test('uses the alternate geocoder when the first service is unavailable', async () => {
    const a = app(async url => url.includes('nominatim') ? {ok:false, status:503} : response({
        features: [{geometry: {coordinates: [135.77, 35.01]}, properties: {name: 'Kyoto', country: 'Japan'}}]
    }));
    const coords = await a.context.geocodeLocation('京都');
    assert.equal(coords.lat, 35.01);
    assert.equal(coords.lon, 135.77);
    assert.equal(coords.display_name, 'Kyoto, Japan');
});

test('selects regional databases across the dateline and misses distant regions', async () => {
    const a = app(async () => response(JSON.parse(fs.readFileSync('overpass-regions.json', 'utf8'))));
    for (const [lat, lon, endpoint] of [
        [42.3588, -71.0578, 'api-na'], [35.0116, 135.7681, 'api-as'],
        [38.7078, -9.1366, 'api'], [-21.1342, -175.2036, 'api-oc']
    ]) {
        a.run('regionCoverage = null');
        const endpoints = await a.context.regionalPlaceServices({lat, lon}, 10000);
        assert.ok(endpoints.some(url => url.includes(`/${endpoint}/interpreter`)));
    }
    const ring = [[179, 0], [180, 0], [180, 1], [179, 1], [179, 0]];
    assert.equal(a.context.regionTouchesSearch(ring, {lat: 0.5, lon: -179.99}, 5000), true);
    assert.equal(a.context.regionTouchesSearch(ring, {lat: 0.5, lon: -170}, 5000), false);
});

test('merges nearby map duplicates but preserves separate branches and institution names', async () => {
    const gallery = {name: 'Art Institute', tourism: 'gallery', website: 'gallery-site.org'};
    let calls = 0;
    const a = app(async () => {
        calls++;
        return response({elements: [
            {type: 'node', lat: 37, lon: -122, tags: gallery},
            {type: 'way', center: {lat: 37.0001, lon: -122}, tags: {...gallery, 'contact:email': 'info@gallery-site.org'}},
            {type: 'node', lat: 37.02, lon: -122, tags: gallery}
        ]});
    });
    const coordinates = {lat: 37, lon: -122};
    const results = await a.context.searchCulturalOrganizations(coordinates, 5000);
    assert.equal(results.length, 2);
    assert.equal(results[0].website, 'https://gallery-site.org/');
    assert.equal(results[0].email, 'info@gallery-site.org');
    const initialCalls = calls;
    results[0].email = 'changed@another-site.org';
    const repeated = await a.context.searchCulturalOrganizations(coordinates, 5000);
    assert.equal(repeated[0].email, 'info@gallery-site.org');
    assert.equal(calls, initialCalls);
});

test('shows places before contact-page checks finish', async () => {
    const a = app(async url => response(url.includes('nominatim') ? [{lat:'37',lon:'-122'}] :
        {elements:[{tags:{name:'Local Gallery',tourism:'gallery',website:'https://example.org'}}]}));
    a.run('processContactPagesFast = () => new Promise(() => {})');
    await a.context.handleSearch();
    assert.equal(a.elements.resultsTbody.children.length, 1);
    assert.equal(a.elements.tableContainer.style.display, 'block');
    assert.equal(a.elements.searchBtn.disabled, false);
    assert.equal(a.elements.downloadCsvBtn.disabled, false);
});

test('shows errors for failed and empty searches', async () => {
    const failed = app(async () => {throw new Error('Network unavailable');});
    await failed.context.handleSearch();
    assert.match(failed.elements.errorMessage.querySelector().textContent, /location services are unavailable/);
    assert.equal(failed.elements.resultsSection.style.display, 'block');
    assert.equal(failed.elements.searchBtn.disabled, false);
    const empty = app(async url => response(url.includes('nominatim') ? [{lat:'37',lon:'-122'}] : {elements:[]}));
    await empty.context.handleSearch();
    assert.match(empty.elements.errorMessage.querySelector().textContent, /No cultural organizations/);
    assert.equal(empty.elements.downloadCsvBtn.disabled, true);
});

test('exports CSV rows with contact details', async () => {
    const a = app();
    let exported;
    a.context.Blob = Blob;
    a.context.URL = {createObjectURL(blob) {exported = blob; return 'blob:test';}, revokeObjectURL() {}};
    a.context.document.createElement = () => ({click() {}});
    a.run(`currentResults = [{name:'Gallery, "Art"', website:'https://example.org', email:'hello@example.org',
        phone:'123', contactPage:'', type:'Art Gallery', address:'Main Street'}]; downloadCsv()`);
    const csv = await exported.text();
    assert.match(csv, /Organization Name,Website,Email,Phone,Contact Page,Type,Address/);
    assert.match(csv, /"Gallery, ""Art""",https:\/\/example.org,hello@example.org,123,,Art Gallery,Main Street/);
});
