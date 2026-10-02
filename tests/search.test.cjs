const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function app(fetch) {
    function element() {
        return {style: {}, textContent: '', innerHTML: '', disabled: false,
            children: [], appendChild(child) { this.children.push(child); },
            querySelector() { return this.message ||= element(); }, addEventListener() {}};
    }
    const context = vm.createContext({fetch, AbortController, setTimeout, clearTimeout,
        console: {log() {}, warn() {}, error() {}},
        document: {addEventListener() {}, querySelectorAll() {return [];}, createElement: element}});
    vm.runInContext(fs.readFileSync('app.js', 'utf8'), context);
    const elements = Object.fromEntries(['locationInput', 'searchBtn', 'radiusSlider', 'radiusDisplay',
        'resultsSection', 'loadingContainer', 'errorMessage', 'tableContainer', 'resultsTbody',
        'resultsCount', 'downloadCsvBtn'].map(key => [key, element()]));
    elements.resultsSection.style.display = 'none';
    elements.radiusSlider.value = '5';
    elements.locationInput.value = 'Test City';
    context.testElements = elements;
    vm.runInContext('elements = testElements', context);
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

test('tries the backup server and reads all place types', async () => {
    const requests = [];
    const a = app(async (url, options) => {
        requests.push({url, query: decodeURIComponent(options.body.slice(5))});
        if (requests.length === 1) return {ok:false, status:503};
        return response({elements:[{type:'relation', id:1, center:{lat:37,lon:-122}, tags:{name:'Art Store',shop:'art'}}]});
    });
    const places = await a.context.searchCulturalOrganizations({lat:37,lon:-122}, 5000);
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0].url, requests[1].url);
    assert.match(requests[0].query, /nwr\["shop"/);
    assert.match(requests[0].query, /out center tags/);
    assert.doesNotMatch(requests[0].query, /\b(node|way)\[/);
    assert.equal(places[0].lat, 37);
    assert.equal(places[0].type, 'Art Store');
});

test('does not treat an incomplete search as an empty result', async () => {
    const a = app(async () => response({remark:'runtime error: timeout', elements:[]}));
    await assert.rejects(a.context.searchCulturalOrganizations({lat:37,lon:-122}, 5000), /could not complete/);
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
    assert.equal(failed.elements.errorMessage.querySelector().textContent, 'Network unavailable');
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
