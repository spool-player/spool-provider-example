// SPDX-License-Identifier: 0BSD
import { films, film } from './films.mjs';
import { isVideoFilename, parseListing } from './listing.mjs';

const server = 'https://download.blender.org/';
const libraryId = 'films';
const listingLifetimeMs = 5 * 60 * 1000;

// These labels describe filenames. They do not establish media dimensions.
// A line count takes precedence, as in a 1080p transcode of a 4K original.
export function quality(name) {
    const lines = /(?:^|[._-])(\d{3,4})p(?=[._-]|$)/i.exec(name);
    if (lines)
        return lines[1] + 'p';
    if (/(?:^|[._-])4k(?=[._-]|$)/i.test(name))
        return '4K';
    const width = /(?:^|[_-])(\d{3,4})(?=[_.-])/.exec(name);
    return width ? width[1] + ' wide' : '';
}

function item(entry) {
    return {
        id: entry.id, title: entry.title, type: 'Movie', year: entry.year, overview: entry.overview,
        genres: entry.genres.slice(), runtimeTicks: String(entry.minutes * 60 * 10000000),
        // Without an artwork template Spool uses an HTTPS poster tag as its URL.
        posterTag: entry.poster || ''
    };
}

function page(rows, args, seekable = false) {
    const { cursor, offset, limit = 50 } = args;
    const validCursor = cursor === undefined
        || (typeof cursor === 'string' && /^(0|[1-9]\d*)$/.test(cursor) && Number.isSafeInteger(Number(cursor)));
    const validOffset = offset === undefined
        || (seekable && cursor === undefined && Number.isSafeInteger(offset) && offset >= 0);
    if (!validCursor || !validOffset || !Number.isSafeInteger(limit) || limit < 1)
        throw new Error('invalid_pagination');
    const start = Math.min(offset === undefined ? Number(cursor || 0) : offset, rows.length);
    const end = Math.min(start + Math.min(limit, 100), rows.length);
    const exhausted = end === rows.length;
    const result = { items: rows.slice(start, end).map(item), total: rows.length,
        exhausted, cursor: exhausted ? null : String(end) };
    if (seekable)
        result.seekable = true;
    return result;
}

function libraryRows(args) {
    if ((args.parentId && args.parentId !== libraryId) || (args.collectionType && args.collectionType !== 'movies')
        || args.studio)
        return [];
    const { genres, years } = args.filters || {};
    return films.filter(entry => (!args.genre || entry.genres.includes(args.genre))
        && (!Array.isArray(genres) || !genres.length || genres.some(genre => entry.genres.includes(genre)))
        && (!Array.isArray(years) || !years.length || years.includes(String(entry.year))));
}

function titleOrder(a, b) {
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
}

function browseRows(args) {
    const rows = libraryRows(args);
    const compare = args.sortBy === 'PremiereDate' ? (a, b) => a.year - b.year
        : args.sortBy === 'Runtime' ? (a, b) => a.minutes - b.minutes : titleOrder;
    const direction = args.sortOrder === 'Descending' ? -1 : 1;
    return rows.sort((a, b) => direction * (compare(a, b) || titleOrder(a, b)));
}

function mediaUrl(folder, name) {
    return (folder.origin || server) + folder.path + encodeURIComponent(name);
}

// Only a film folder can stand in for the film. Trailers are listed for the
// picker but never become the film's default edition.
function isFilm(folder) {
    return folder.label === 'Film';
}

function mediaContainer(name) {
    return name.slice(name.lastIndexOf('.') + 1).toLowerCase().replace(/^ogv$/, 'ogg');
}

function streamsFor(folder, file) {
    return file.subtitles.map(({ name, codec, language, forced }, index) => {
        const stream = { index, type: 'Subtitle', external: true, codec, title: name, url: mediaUrl(folder, name) };
        if (language)
            stream.language = language;
        if (forced)
            stream.forced = true;
        return stream;
    });
}

function responseFiles(response) {
    const status = response && response.status;
    if (status === 200)
        return parseListing(response.body);
    if (Number.isInteger(status) && status >= 300 && status < 400)
        throw new Error('redirect_not_allowed');
    if (status === 401 || status === 403)
        throw new Error('access_denied');
    if (Number.isInteger(status) && status >= 400 && status <= 599)
        throw new Error('http_' + status);
    throw new Error('invalid_listing');
}

export function createSource(_configuration, _sourceHost) {
    const cache = new Map();

    function folderFiles(folder, host) {
        // Fixed files on a server without directory listings.
        if (folder.files)
            return Promise.resolve(folder.files.map(name => ({ name, size: undefined, subtitles: [] })));
        const cached = cache.get(folder.path);
        if (cached && cached.expires > Date.now())
            return Promise.resolve(cached.files);

        // Operation hosts own cancellation. Share finished results only.
        return Promise.resolve().then(() => host.http(server + folder.path)).then(responseFiles, error => {
            const code = error && (typeof error === 'string' ? error : error.message);
            const safeCode = code === 'response_limit' || code === 'operation_timeout' ? code : 'network_error';
            throw new Error(safeCode);
        }).then(files => {
            const current = cache.get(folder.path);
            if (!current || current.expires <= Date.now())
                cache.set(folder.path, { files, expires: Date.now() + listingLifetimeMs });
            return files;
        });
    }

    function listing(entry, host) {
        return Promise.all(entry.folders.map(folder => folderFiles(folder, host).then(files => ({ folder, files }),
            error => ({ error })))).then(results => {
            const choices = [];
            const failure = results.find(result => result.error);
            for (const result of results) {
                if (result.files) {
                    for (const file of result.files)
                        choices.push({ folder: result.folder, file });
                }
            }
            if (failure && choices.length === 0)
                throw failure.error;
            const films = choices.filter(choice => isFilm(choice.folder));
            const filmFailure = results.find((result, index) => result.error && isFilm(entry.folders[index]));
            return { choices, films, filmFailure: filmFailure && filmFailure.error, partial: Boolean(failure) };
        });
    }

    function select(args, host, download) {
        const entry = film(args.itemId);
        // Recognize the previous picker answer as well as the SDK's variantId.
        const id = args.file === undefined ? args.variantId : args.file;
        if (id === undefined) {
            return listing(entry, host).then(({ films, filmFailure }) => {
                // Never offer another folder, such as the trailer, as the film.
                if (!films.length)
                    throw filmFailure || new Error('nothing_to_play');
                return { pick: { kind: 'file', itemId: entry.id, title: entry.title, download } };
            });
        }
        const folder = typeof id === 'string' && entry.folders.find(candidate => id.startsWith(candidate.path));
        const name = folder && id.slice(folder.path.length);
        if (!isVideoFilename(name))
            throw new Error('selected_variant_unavailable');
        return folderFiles(folder, host).then(files => {
            const file = files.find(candidate => candidate.name === name);
            if (!file)
                throw new Error('selected_variant_unavailable');
            return { folder, file, container: mediaContainer(name), url: mediaUrl(folder, name), variantId: id };
        });
    }

    return {
        describe: () => ({ capabilities: { search: true, downloads: true } }),
        libraries: () => ({ items: [{ id: libraryId, title: 'Open Movies', collectionType: 'movies' }] }),
        browse: (args = {}) => page(browseRows(args), args, true),
        latest: (args = {}) => page(libraryRows(args).sort((a, b) => b.year - a.year), args),
        filterOptions: (args = {}) => {
            const rows = libraryRows(args);
            return { genres: Array.from(new Set([].concat(...rows.map(entry => entry.genres)))).sort(),
                years: Array.from(new Set(rows.map(entry => entry.year))).sort((a, b) => b - a),
                supported: ['genres', 'years'] };
        },
        items: (args = {}) => page(Array.isArray(args.ids)
            ? args.ids.map(id => films.find(entry => entry.id === id)).filter(Boolean) : [], args),
        search: (args = {}) => {
            const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
            return page(query ? films.filter(entry => entry.title.toLowerCase().includes(query)) : [], args);
        },
        details: (args, host) => {
            const entry = film(args && args.itemId);
            return listing(entry, host).then(({ films, filmFailure }) => {
                if (!films.length && filmFailure)
                    throw filmFailure;
                const result = item(entry);
                // Variants are editions of the film itself. Without one the item is not playable.
                if (!films.length)
                    result.virtual = true;
                result.variants = films.map(({ folder, file }) => {
                    const label = quality(file.name);
                    const variant = { id: folder.path + file.name, label: label ? folder.label + ' ' + label : folder.label,
                        container: mediaContainer(file.name), filename: file.name };
                    if (file.size !== undefined)
                        variant.sizeBytes = String(file.size);
                    return variant;
                });
                result.links = [{ name: 'Blender Studio', url: 'https://studio.blender.org/films/' }];
                return { item: result };
            });
        },

        // Custom operation called by the picker. Keep rows limited to display data.
        files: (args, host) => listing(film(args && args.itemId), host).then(({ choices, partial }) => ({
            items: choices.map(({ folder, file }) => ({ id: folder.path + file.name, title: file.name,
                kind: folder.label, quality: quality(file.name), size: file.size === undefined ? null : file.size })),
            partial
        })),

        resolve: (args = {}, host) => {
            if (args.forceTranscode === true)
                throw new Error('transcode_unavailable');
            return select(args, host, false).then(result => {
                if (result.pick)
                    return result;
                const { folder, file, url, variantId, container } = result;
                const resolved = { url, variantId, container, playMethod: 'DirectPlay' };
                if (file.size !== undefined) {
                    // File size belongs to this edition. Dimensions, bitrate and duration are unmeasured.
                    resolved.source = { bitrate: 0, width: 0, height: 0, sizeBytes: file.size };
                    resolved.delivery = { sizeBytes: file.size };
                }
                const streams = streamsFor(folder, file);
                if (streams.length)
                    resolved.streams = streams;
                return resolved;
            });
        },
        download: (args = {}, host) => {
            if (args.mode !== 'original')
                throw new Error('download_transcode_unavailable');
            return select(args, host, true).then(result => {
                if (result.pick)
                    return result;
                const { url, container, file } = result;
                const plan = { url, container };
                if (file.size !== undefined)
                    plan.size = file.size;
                if (host.isLogEnabled('debug')) {
                    const fields = { container };
                    if (plan.size !== undefined)
                        fields.size = plan.size;
                    host.log('debug', 'Original download selected', fields);
                }
                return plan;
            });
        }
    };
}
