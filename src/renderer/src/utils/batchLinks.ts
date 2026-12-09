/** The most links one batch takes: each is checked with a request of its own. */
export const MAX_BATCH_LINKS = 500

/** One `[start-end]` range in a link. Zero-padded when `start` is, so `[001-100]` gives 001, 002… */
const RANGE = /\[(\d{1,9})-(\d{1,9})\]/

/**
 * Expands the `[001-100]` ranges of a web link into one link per number, as batch downloaders
 * do for numbered files (`https://example.com/img[001-100].jpg`). A link without a range, a
 * magnet link, and a range that runs backwards or past `limit` links come back as they are.
 */
export function expandRanges(link: string, limit = MAX_BATCH_LINKS): string[] {
  if (!/^https?:\/\//i.test(link)) return [link]
  const match = RANGE.exec(link)
  if (!match) return [link]
  const [whole, from, to] = match
  const first = Number(from)
  const last = Number(to)
  if (last < first || last - first + 1 > limit) return [link]
  const width = from.startsWith('0') ? from.length : 0
  const out: string[] = []
  for (let n = first; n <= last && out.length < limit; n++) {
    const next = link.replace(whole, String(n).padStart(width, '0'))
    // A second range in the same link expands each of these in turn.
    out.push(...expandRanges(next, limit - out.length))
  }
  return out
}

export interface BatchLinks {
  links: string[]
  /** More were given than a batch takes, so the rest were left out. */
  truncated: boolean
}

/**
 * The links in pasted text: one per line, or separated by any whitespace. Anything that isn't a
 * web or magnet link is skipped, repeats are dropped, and ranges are expanded.
 */
export function parseBatchLinks(text: string): BatchLinks {
  const seen = new Set<string>()
  const links: string[] = []
  let truncated = false
  for (const token of text.split(/\s+/)) {
    // Web and magnet links only: a file path can hold spaces, which this splits on. A .torrent
    // or .nzb file is added from New download.
    if (!/^(https?:\/\/|magnet:\?)/i.test(token)) continue
    const link = token
    for (const expanded of expandRanges(link)) {
      if (seen.has(expanded)) continue
      if (links.length >= MAX_BATCH_LINKS) {
        truncated = true
        break
      }
      seen.add(expanded)
      links.push(expanded)
    }
  }
  return { links, truncated }
}

/** `name.ext` → `name (2).ext`, for files in one batch that would otherwise share a name. */
export function uniqueFileNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    let candidate = name
    let count = 2
    const dot = name.lastIndexOf('.')
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    while (used.has(candidate.toLowerCase())) candidate = `${stem} (${count++})${ext}`
    used.add(candidate.toLowerCase())
    return candidate
  })
}

/**
 * IDM-style wildcard: every `*` in `pattern` is replaced by each number from `from` to `to`,
 * zero-padded to `pad` digits (0 for none). `https://x.test/img*.jpg`, 1 to 3, pad 3 gives
 * img001.jpg, img002.jpg, img003.jpg. Returns [] for a pattern with no `*` or a bad range.
 */
export function expandWildcard(
  pattern: string,
  from: number,
  to: number,
  pad = 0,
  limit = MAX_BATCH_LINKS
): string[] {
  const link = pattern.trim()
  if (!link.includes('*') || !/^https?:\/\//i.test(link)) return []
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return []
  const out: string[] = []
  for (let n = from; n <= to && out.length < limit; n++) {
    out.push(link.replaceAll('*', String(n).padStart(Math.max(0, pad), '0')))
  }
  return out
}
