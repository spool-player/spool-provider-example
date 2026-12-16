// SPDX-License-Identifier: 0BSD
import { parseListing } from '../logic/listing.mjs';
import { createSource, quality } from '../logic/provider.mjs';

const server = 'https://download.blender.org/';
const commons = 'https://upload.wikimedia.org/';
const feature = 'Sintel.2010.1080p.mkv';
const trailer = 'Sintel_Trailer.720p.DivX_Plus_HD.mkv';
const filmId = 'wikipedia/commons/transcoded/f/f1/Sintel_movie_4K.webm/Sintel_movie_4K.webm.1080p.vp9.webm';
const originalId = 'wikipedia/commons/f/f1/Sintel_movie_4K.webm';
const trailerId = 'durian/trailer/' + trailer;
const secret = 'https://user:secret@example.invalid/?token=secret';

function equal(actual, expected, message) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(message + ': got ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected));
}

function rejects(call, code) {
    return Promise.resolve().then(call).then(() => {
        throw new Error('expected ' + code);
    }, error => equal(error.message, code, 'error code'));
}

function row(href, size = '4096', date = '06-Jul-2021') {
    return '<a href="' + href + '">display name</a> ' + date + ' 14:21 ' + size;
}

function listing(...rows) {
    return '<html><pre>' + rows.join('\r\n') + '</pre></html>';
}

function ok(...rows) {
    return { status: 200, body: listing(...rows) };
}

function hostFor(respond = path => path === 'durian/trailer/' ? ok(row(trailer, '14625077')) : { status: 404 },
    logEnabled = false) {
    const requests = [];
    const logs = [];
    return {
        requests, logs,
        isLogEnabled: () => logEnabled,
        log: (level, message, fields) => logs.push({ level, message, fields }),
        http(url, options) {
            equal(url.startsWith(server), true, 'requests stay on the declared origin');
            equal(options, undefined, 'catalogue requests send no credentials or headers');
            requests.push(url.slice(server.length));
            return Promise.resolve(respond(url.slice(server.length)));
        }
    };
}

function itemIds(result) {
    return result.items.map(item => item.id);
}

export const cases = {
    'catalogue identity and available capabilities'() {
        const source = createSource({ password: secret }, {});
        equal(source.describe(), { capabilities: { search: true, downloads: true } }, 'public capability offers');
        equal(source.libraries(), { items: [{ id: 'films', title: 'Open Movies', collectionType: 'movies' }] },
            'single film library');
        const item = source.items({ ids: ['elephants-dream'] }).items[0];
        equal(item.posterTag, server + 'ED/cover.jpg', 'direct HTTPS artwork');
        equal(item.runtimeTicks, '6600000000', 'catalogue duration in decimal ticks');
    },

    'sequential and positional browse'() {
        const source = createSource({}, {});
        const first = source.browse({ parentId: 'films', sortBy: 'SortName', limit: 3 });
        equal(itemIds(first), ['big-buck-bunny', 'elephants-dream', 'sintel'], 'title order');
        equal([first.cursor, first.exhausted, first.total, first.seekable], ['3', false, 4, true], 'first-page metadata');
        const last = source.browse({ limit: 3, cursor: first.cursor });
        equal([itemIds(last), last.exhausted, last.cursor], [['tears-of-steel'], true, null], 'final page');
        equal(itemIds(source.browse({ limit: 1, offset: 2 })), ['sintel'], 'seek by offset');
        equal(source.browse({ limit: 10, offset: 100 }), { items: [], total: 4, exhausted: true, cursor: null,
            seekable: true }, 'offset past end');
    },

    'malformed page inputs are rejected without a looping cursor'() {
        const source = createSource({}, {});
        const invalid = [{ cursor: '-1' }, { cursor: '1.5' }, { cursor: '01' }, { cursor: '1e2' }, { cursor: '' },
            { cursor: 2 }, { cursor: '1\n' }, { cursor: '9007199254740992' }, { offset: -1 }, { offset: '2' },
            { offset: 2, cursor: '1' }, { limit: 0 }, { limit: 0.5 }, { limit: '2' }, { limit: Infinity }];
        return Promise.all(invalid.map(args => rejects(() => source.browse(args), 'invalid_pagination')))
            .then(() => rejects(() => source.search({ query: 'sintel', offset: 0 }), 'invalid_pagination'));
    },

    'library filters, scope and sort direction'() {
        const source = createSource({}, {});
        equal(source.filterOptions({ parentId: 'films' }), { genres: ['Animation', 'Comedy', 'Fantasy', 'Science Fiction'],
            years: [2012, 2010, 2008, 2006], supported: ['genres', 'years'] }, 'actual filter options');
        equal(itemIds(source.browse({ genre: 'Animation', filters: { years: ['2008', '2012'] } })), ['big-buck-bunny'],
            'genre and year intersection');
        equal(itemIds(source.browse({ collectionType: 'music' })), [], 'unrelated collection');
        equal(itemIds(source.latest({ parentId: 'elsewhere' })), [], 'unrelated library');
        equal(itemIds(source.latest({ limit: 2 })), ['tears-of-steel', 'sintel'], 'newest first');
        equal(itemIds(source.browse({ sortBy: 'Runtime', sortOrder: 'Descending', limit: 2 })),
            ['sintel', 'tears-of-steel'], 'runtime sort');
    },

    'ID lookup preserves order and duplicates'() {
        const source = createSource({}, {});
        const args = { ids: ['tears-of-steel', null, 'sintel', 'unknown', 'sintel'], limit: 2 };
        const first = source.items(args);
        equal([itemIds(first), first.total], [['tears-of-steel', 'sintel'], 3], 'requested ID order');
        equal(itemIds(source.items(Object.assign({}, args, { cursor: first.cursor }))), ['sintel'], 'duplicate retained');
        equal(source.items({ ids: 'sintel' }).items, [], 'non-array input');
    },

    'search is trimmed, case-insensitive and paginated'() {
        const source = createSource({}, {});
        equal(itemIds(source.search({ query: '  StEEl  ' })), ['tears-of-steel'], 'normalized search');
        const first = source.search({ query: 'e', limit: 1 });
        equal([first.total, first.cursor, first.exhausted], [3, '1', false], 'bounded search');
        equal(itemIds(source.search({ query: 'e', limit: 2, cursor: first.cursor })),
            ['elephants-dream', 'tears-of-steel'], 'search continuation');
        for (const query of [undefined, null, ' ', {}, 'no results'])
            equal(source.search({ query }).items, [], 'empty search result');
    },

    'listing skips malformed links and keeps valid files in server order'() {
        const files = parseListing(listing(row('../'), row('sintel.4k.mkv.zip'), row('sound.flac'), row('subs/'),
            row('%bad.mp4'), row('evil%2ffile.mp4'), row('evil%5cfile.mp4'), row('%00file.mp4'), row('javascript:bad.mp4'),
            row('file.mp4?key=secret'), row('file.mov#anchor'), row('empty.mp4', '0'),
            row('invisible%E2%80%AE.mp4'), 'error: ' + row('inline.mp4'), row(feature, '1180090590'),
            row('%53intel.2010.1080p.mkv', '100'), row('A%20B&amp;C%23%3F%25.MOV', '2G'),
            row('D%C3%A9mo.ogv', '9007199254740993', '2026-01-01'), row('missing-size.m4v', '-')));
        equal(files.map(file => [file.name, file.size]), [[feature, 1180090590], ['A B&C#?%.MOV', undefined],
            ['Démo.ogv', undefined], ['missing-size.m4v', undefined]], 'safe decoded names and optional exact sizes');
        equal([quality(feature), quality(trailer), quality('ED_1024.avi'), quality('Sintel.4k.mkv'),
            quality('track4key_2010preview.mp4'), quality('Sintel_movie_4K.webm.1080p.vp9.webm')],
        ['1080p', '720p', '1024 wide', '4K', '', '1080p'], 'filename quality labels');
        equal(parseListing(listing(row('archive.zip'))), [], 'a valid empty directory');
        equal(parseListing(listing('<a href="../">../</a>')), [], 'a parent-only directory has no files');
    },

    'listing rejects invalid documents and bounds oversized responses'() {
        const tooMany = Array.from({ length: 257 }, (_, index) => row('video' + index + '.mp4'));
        return Promise.all([
            rejects(() => parseListing(null), 'invalid_listing'),
            rejects(() => parseListing('<html>error: ' + secret + '</html>'), 'invalid_listing'),
            rejects(() => parseListing(listing(secret)), 'invalid_listing'),
            rejects(() => parseListing('<pre>'.repeat(100000)), 'invalid_listing'),
            rejects(() => parseListing('<pre>' + 'x'.repeat(1024 * 1024)), 'response_limit'),
            rejects(() => parseListing(listing(...tooMany)), 'response_limit')
        ]);
    },

    'details, picker and selected direct-play metadata agree'() {
        const host = hostFor();
        const source = createSource({}, {});
        const itemId = 'sintel';
        return source.details({ itemId, videoPreviews: false }, host).then(({ item }) => {
            equal(item.variants.map(variant => [variant.id, variant.label, variant.container, 'sizeBytes' in variant]),
                [[filmId, 'Film 1080p', 'webm', false], [originalId, 'Film 4K', 'webm', false]],
                'only film editions are variants; fixed files have no listed size');
            equal([item.virtual, item.preview], [undefined, undefined], 'a playable film without previews');
            return source.resolve({ itemId }, host);
        }).then(({ pick }) => {
            equal(pick, { kind: 'file', itemId, title: 'Sintel', download: false }, 'playback picker arguments');
            return source.files({ itemId: pick.itemId }, host);
        }).then(({ items, partial }) => {
            equal([items.map(row => [row.id, row.kind, row.quality]), partial],
                [[[filmId, 'Film', '1080p'], [originalId, 'Film', '4K'], [trailerId, 'Trailer', '720p']], false],
                'picker rows name the trailer as one');
            return source.resolve({ itemId, variantId: items[2].id, videoPreviews: true }, host);
        }).then(result => {
            equal(result, { url: server + trailerId, variantId: trailerId, container: 'mkv', playMethod: 'DirectPlay',
                source: { bitrate: 0, width: 0, height: 0, sizeBytes: 14625077 }, delivery: { sizeBytes: 14625077 } },
                'an explicitly chosen trailer, with unknown duration and video analysis');
            return source.resolve({ itemId, variantId: trailerId, file: originalId }, host);
        }).then(result => {
            equal(result, { url: commons + originalId, variantId: originalId, container: 'webm', playMethod: 'DirectPlay' },
                'older picker answer takes effect on the fixed film origin');
            equal(host.requests, ['durian/trailer/'], 'fixed files need no listing; the settled cache covers later calls');
        });
    },

    'a trailer never stands in for a missing film'() {
        // Blender's Sintel folder now holds only archives; the trailer was played as the film.
        const host = hostFor(path => path === 'demo/movies/ToS/' ? ok(row('tears_of_steel_1080p.mov.zip'))
            : path === 'ED/' ? { status: 503 } : { status: 404 });
        const source = createSource({}, {});
        return source.details({ itemId: 'tears-of-steel' }, host).then(({ item }) => {
            equal([item.title, item.virtual, item.variants], ['Tears of Steel', true, []],
                'details still display, but the film is not playable');
            return rejects(() => source.resolve({ itemId: 'tears-of-steel' }, host), 'nothing_to_play');
        }).then(() => rejects(() => source.details({ itemId: 'elephants-dream' }, host), 'http_503'))
            .then(() => source.details({ itemId: 'big-buck-bunny' }, hostFor(() => ({ status: 503 }))))
            .then(({ item }) => {
                equal([item.virtual, item.variants.map(variant => variant.label)], [undefined, ['Film 1080p', 'Film 4K']],
                    'a trailer folder failure leaves the film playable');
            });
    },

    'external subtitles belong to one edition and its approved origin'() {
        const name = 'Téars & Steel.mp4';
        const encoded = 'T%C3%A9ars%20%26%20Steel';
        const host = hostFor(() => ok(row(encoded + '.mp4'), row(encoded + '.mkv'), row(encoded + '.srt'),
            row(encoded + '.mp4.en-US.forced.VTT'), row(encoded + '.mp4.de.srt'), row(encoded + '.mkv.fr.ass'),
            row(encoded + '.mp4%2fwrong.srt'), row('other.en.srt')));
        const source = createSource({}, {});
        return source.resolve({ itemId: 'tears-of-steel', variantId: 'demo/movies/ToS/' + name }, host).then(result => {
            const prefix = server + 'demo/movies/ToS/' + encoded + '.mp4';
            equal(result.url, prefix, 'escaped selected media URL');
            equal(result.streams, [
                { index: 0, type: 'Subtitle', external: true, codec: 'srt', title: 'Téars & Steel.mp4.de.srt',
                    url: prefix + '.de.srt', language: 'de' },
                { index: 1, type: 'Subtitle', external: true, codec: 'vtt', title: 'Téars & Steel.mp4.en-US.forced.VTT',
                    url: prefix + '.en-US.forced.VTT', language: 'en-us', forced: true }
            ], 'only matching sidecars with stable indexes');
        });
    },

    'subtitle stem matching prefers exact and unique editions'() {
        const files = parseListing(listing(row('film.mp4'), row('film.en.mp4'), row('film.en.srt'), row('film.fr.ssa')));
        equal(files.map(file => file.subtitles), [[{ name: 'film.fr.ssa', codec: 'ssa', language: 'fr' }],
            [{ name: 'film.en.srt', codec: 'srt' }]], 'language suffix versus exact stem');
    },

    'subtitle output is stable and bounded per edition'() {
        const subtitles = Array.from({ length: 40 }, (_, index) => row('movie.en-aa' + (39 - index) + '.srt'));
        const [file] = parseListing(listing(row('movie.mp4'), ...subtitles));
        equal(file.subtitles.length, 32, 'bounded subtitle tracks');
        const names = subtitles.map(link => link.split('"')[1]).sort().slice(0, 32);
        equal(file.subtitles.map(track => track.name), names, 'stable order independent of server order');
    },

    'variant and item validation precedes network access'() {
        const source = createSource({}, {});
        const host = hostFor();
        const bad = [null, 0, '', '../file.mp4', 'durian/trailer/../../file.mp4', 'durian/trailer/', secret,
            'durian/trailer/back\\slash.mp4', 'durian/trailer/subtitle.srt', 'ED/another-item.ogv',
            'durian/movies/' + feature, 'wikipedia/commons/f/f1/Other.webm', 'wikipedia/commons/f/f1/../c0/Big_Buck_Bunny_4K.webm'];
        return Promise.all(bad.map(variantId => rejects(() => source.resolve({ itemId: 'sintel', variantId }, host),
            'selected_variant_unavailable'))).then(() => rejects(() => source.details({ itemId: secret }, host), 'not_found'))
            .then(() => rejects(() => source.files({}, host), 'not_found')).then(() => {
                equal(host.requests, [], 'invalid scoped IDs never become HTTP requests');
                return rejects(() => source.resolve({ itemId: 'sintel', variantId: 'durian/trailer/missing.mp4' }, host),
                    'selected_variant_unavailable');
            }).then(() => equal(host.requests, ['durian/trailer/'], 'a valid-looking ID still requires listing membership'));
    },

    'known and unknown download size and container'() {
        const host = hostFor(() => ok(row('film.OGV'), row('unknown.m4v', '1.1G')), true);
        const source = createSource({}, {});
        const args = { itemId: 'elephants-dream', mode: 'original' };
        return source.download(args, host).then(({ pick }) => {
            equal(pick.download, true, 'download picker is identified');
            return source.download(Object.assign({}, args, { variantId: 'ED/film.OGV' }), host);
        }).then(plan => {
            equal(plan, { url: server + 'ED/film.OGV', container: 'ogg', size: 4096 }, 'complete Ogg file');
            return source.download(Object.assign({}, args, { variantId: 'ED/unknown.m4v' }), host);
        }).then(plan => {
            equal(plan, { url: server + 'ED/unknown.m4v', container: 'm4v' }, 'rounded size is omitted');
            equal(host.logs, [
                { level: 'debug', message: 'Original download selected', fields: { container: 'ogg', size: 4096 } },
                { level: 'debug', message: 'Original download selected', fields: { container: 'm4v' } }
            ], 'download diagnostics contain no item, filename or URL');
            return source.resolve({ itemId: args.itemId, variantId: 'ED/unknown.m4v' }, host);
        }).then(result => {
            equal([result.source, result.delivery], [undefined, undefined], 'unknown playback metadata is omitted');
            return source.files({ itemId: args.itemId }, host);
        }).then(({ items }) => equal(items[1].size, null, 'picker distinguishes unavailable size from zero'));
    },

    'unsupported conversions and empty listings'() {
        const host = hostFor(() => ok(row('movie.zip')));
        const source = createSource({}, {});
        return Promise.all([
            rejects(() => source.download({ itemId: 'elephants-dream', mode: 'transcoded' }, host),
                'download_transcode_unavailable'),
            rejects(() => source.resolve({ itemId: 'elephants-dream', forceTranscode: true }, host), 'transcode_unavailable')
        ]).then(() => {
            equal(host.requests, [], 'unavailable modes fail without I/O');
            return rejects(() => source.download({ itemId: 'elephants-dream', mode: 'original' }, host), 'nothing_to_play');
        }).then(() => source.details({ itemId: 'elephants-dream' }, host))
            .then(({ item }) => equal(item.variants, [], 'catalogue details still display for an empty listing'));
    },

    'HTTP errors use allowlisted codes and never echo bodies or redirect locations'() {
        const responses = [[{ status: 302, location: secret }, 'redirect_not_allowed'], [{ status: 401 }, 'access_denied'],
            [{ status: 403 }, 'access_denied'], [{ status: 404 }, 'http_404'], [{ status: 429 }, 'http_429'],
            [{ status: 503 }, 'http_503'], [{ status: secret }, 'invalid_listing'],
            [{ status: 200, body: secret }, 'invalid_listing'], [null, 'invalid_listing']];
        return Promise.all(responses.map(([response, code]) => {
            const host = hostFor(() => response);
            const source = createSource({}, {});
            return rejects(() => source.files({ itemId: 'elephants-dream' }, host), code)
                .then(() => equal(host.requests, ['ED/'], 'no redirect follow or I/O with response data'));
        })).then(() => {
            const failures = [[new Error(secret), 'network_error'], [secret, 'network_error'],
                ['response_limit', 'response_limit'], [new Error('operation_timeout'), 'operation_timeout']];
            return Promise.all(failures.map(([reason, code]) => {
                const host = hostFor(() => Promise.reject(reason));
                return rejects(() => createSource({}, {}).files({ itemId: 'elephants-dream' }, host), code);
            }));
        });
    },

    'temporary folder failure keeps available variants and retries only the failed folder'() {
        let trailerAvailable = false;
        const host = hostFor(() => trailerAvailable ? ok(row(trailer)) : { status: 503, body: secret });
        const source = createSource({}, {});
        const args = { itemId: 'sintel' };
        return source.files(args, host).then(first => {
            equal([first.partial, itemIds(first)], [true, [filmId, originalId]], 'partial listing preserves available choices');
            return source.resolve({ itemId: args.itemId, variantId: filmId }, host);
        }).then(result => {
            equal([result.url, host.requests], [commons + filmId, ['durian/trailer/']],
                'selecting an available edition ignores other folders');
            trailerAvailable = true;
            return source.files(args, host);
        }).then(result => {
            equal([result.partial, itemIds(result)], [false, [filmId, originalId, trailerId]], 'temporary failure recovered');
            equal(host.requests, ['durian/trailer/', 'durian/trailer/'], 'only failed folder is retried');
        });
    },

    'concurrent requests own their cancellation and caches are account-scoped'() {
        const source = createSource({}, {});
        const sameItem = { itemId: 'elephants-dream' };
        let rejectFirst;
        const firstHost = hostFor(() => new Promise((resolve, reject) => { rejectFirst = reject; }));
        const secondHost = hostFor(() => ok(row('second.mp4')));
        const first = source.files(sameItem, firstHost);
        const second = source.files(sameItem, secondHost);
        return Promise.resolve().then(() => {
            rejectFirst(new Error(secret));
            return Promise.all([rejects(() => first, 'network_error'), second]);
        }).then(([, result]) => {
            equal(itemIds(result), ['ED/second.mp4'], 'another operation completed after the first failed');
            equal([firstHost.requests, secondHost.requests], [['ED/'], ['ED/']], 'both callers own their requests');
            return createSource({}, {}).files(sameItem, secondHost);
        }).then(() => equal(secondHost.requests, ['ED/', 'ED/'], 'a new account has its own cache'));
    },

    'expired listings are refreshed deterministically'() {
        const realNow = Date.now;
        let now = 1000;
        Date.now = () => now;
        const source = createSource({}, {});
        const host = hostFor(() => ok(row(now + '.mp4')));
        const args = { itemId: 'elephants-dream' };
        return source.files(args, host).then(first => {
            equal(itemIds(first), ['ED/1000.mp4'], 'initial snapshot');
            now += 5 * 60 * 1000;
            return source.files(args, host);
        }).then(result => equal(itemIds(result), ['ED/301000.mp4'], 'fresh data at expiry'))
            .then(() => { Date.now = realNow; }, error => {
                Date.now = realNow;
                throw error;
            });
    }
};

export function run() {
    return Object.keys(cases).reduce((chain, name) => chain.then(() => Promise.resolve().then(cases[name]).catch(error => {
        throw new Error(name + ': ' + error.message);
    })), Promise.resolve());
}
