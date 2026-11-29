// SPDX-License-Identifier: 0BSD

const video = /\.(mkv|mp4|m4v|mov|avi|webm|ogg|ogv)$/i;
const subtitle = /\.(srt|vtt|ass|ssa)$/i;
const maxListingLength = 1024 * 1024;
const maxEntries = 256;

function isFilename(name) {
    // Exclude path delimiters, invisible controls and malformed Unicode. Keep
    // valid right-to-left filenames, but not explicit direction overrides.
    return typeof name === 'string' && name.length <= 255 && name !== '.' && name !== '..'
        && name.trim().length > 0 && !/[/:\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/.test(name);
}

export function isVideoFilename(name) {
    return isFilename(name) && video.test(name);
}

export function parseListing(html) {
    if (typeof html !== 'string')
        throw new Error('invalid_listing');
    if (html.length > maxListingLength)
        throw new Error('response_limit');
    // Find the two delimiters separately. A missing closing tag must not
    // cause a full scan of the remaining body for every opening tag.
    const open = /<pre(?:[ \t][^<>]*)?>/i.exec(html);
    if (!open)
        throw new Error('invalid_listing');
    const body = html.slice(open.index + open[0].length);
    const close = /<\/pre\s*>/i.exec(body);
    if (!close)
        throw new Error('invalid_listing');

    // Parse whole rows independently so one bad link does not mask later
    // files. An empty autoindex has a parent link but no dated file rows.
    const index = body.slice(0, close.index);
    const parent = /^[ \t]*<a[ \t]+href="\.\.\/">[^<\r\n]*<\/a>[ \t]*\r?$/im;
    const row = /^[ \t]*<a[ \t]+href="([^"<>\r\n]{1,1024})">[^<\r\n]*<\/a>[ \t]+(?:\d{2}-[A-Za-z]{3}-\d{4}|\d{4}-\d{2}-\d{2})[ \t]+\d{2}:\d{2}[ \t]+(\d+(?:\.\d+)?[KMGT]?|-)[ \t]*\r?$/gim;
    const entries = new Map();
    let foundRow = false;
    let match;
    while ((match = row.exec(index)) !== null) {
        foundRow = true;
        const href = match[1];
        if (/[/?#\\:]/.test(href) || href !== href.trim())
            continue;
        let name;
        try {
            name = decodeURIComponent(href.replace(/&amp;/g, '&'));
            // Reject malformed Unicode before this filename reaches encodeURIComponent.
            encodeURIComponent(name);
        } catch (_) {
            continue;
        }
        if (!isFilename(name) || (!video.test(name) && !subtitle.test(name)) || entries.has(name))
            continue;
        const bytes = Number(match[2]);
        if (bytes === 0)
            continue;
        const size = Number.isSafeInteger(bytes) && /^\d+$/.test(match[2]) ? bytes : undefined;
        entries.set(name, { name, size });
        if (entries.size > maxEntries)
            throw new Error('response_limit');
    }
    if (!foundRow && !parent.test(index))
        throw new Error('invalid_listing');

    const files = [];
    const byStem = new Map();
    const byName = new Map();
    for (const { name, size } of entries.values()) {
        if (!video.test(name))
            continue;
        const stem = name.slice(0, name.lastIndexOf('.'));
        // A sidecar shared by multiple containers is ambiguous unless it names the full file.
        byStem.set(stem, byStem.has(stem) ? null : name);
        const file = { name, size, subtitles: [] };
        byName.set(name, file);
        files.push(file);
    }

    for (const name of Array.from(entries.keys()).sort()) {
        const suffix = subtitle.exec(name);
        if (!suffix)
            continue;
        const stem = name.slice(0, -suffix[0].length);
        const exact = byName.get(stem) || byName.get(byStem.get(stem));
        const tag = /\.([a-z]{2,3}(?:-[a-z0-9]{2,8})*)(\.forced)?$/i.exec(stem);
        const base = tag ? stem.slice(0, -tag[0].length) : '';
        // Exact stems take precedence over a potential language suffix.
        const file = exact || (!byStem.has(stem) && (byName.get(base) || byName.get(byStem.get(base))));
        if (file && file.subtitles.length < 32) {
            const track = { name, codec: suffix[1].toLowerCase() };
            if (!exact && tag) {
                track.language = tag[1].toLowerCase();
                if (tag[2])
                    track.forced = true;
            }
            file.subtitles.push(track);
        }
    }
    return files;
}
