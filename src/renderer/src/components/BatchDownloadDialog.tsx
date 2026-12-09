import type { ProbeResult, StartDownloadRequest } from '@shared/types'
import { cn } from 'cn'
import { AlertTriangle, ArrowLeft, Check, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useFreeSpace } from '../hooks/useFreeSpace'
import { useNetworkUsage } from '../hooks/useNetworks'
import { useNetworkVisuals } from '../hooks/useNetworkVisuals'
import { useAppStore } from '../store/useAppStore'
import {
  expandWildcard,
  MAX_BATCH_LINKS,
  parseBatchLinks,
  uniqueFileNames
} from '../utils/batchLinks'
import { describeError, fileExtensionBadge, formatBytes, toDisplayPath } from '../utils/format'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'
import { Textarea } from './ui/textarea'

/** How many links are checked at the same time: enough to be quick, few enough for a polite load. */
const PROBE_CONCURRENCY = 4

const labelClass = 'w-16 shrink-0 text-[12.5px] text-[var(--text-secondary)]'

type Row =
  | { url: string; status: 'checking'; include: boolean }
  | { url: string; status: 'ready'; include: boolean; result: ProbeResult }
  | { url: string; status: 'error'; include: false; message: string }

/** Batch download: paste many links (or a numbered range), check them all, then start the ones
 * wanted together into one folder. Each starts as an ordinary download, so the queue and every
 * limit set in Settings apply to it as they would to a single one. */
export function BatchDownloadDialog(): React.JSX.Element {
  const open = useAppStore((store) => store.batchOpen)
  const close = useAppStore((store) => store.closeBatch)
  return (
    <Dialog open={open} disablePointerDismissal onOpenChange={(next) => !next && close()}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100%-2rem)] flex-col gap-0 p-0 sm:max-w-[640px]"
      >
        {/* Mounted only while open, so each opening starts empty. */}
        {open && <BatchForm onDone={close} />}
      </DialogContent>
    </Dialog>
  )
}

function BatchForm({ onDone }: { onDone: () => void }): React.JSX.Element {
  const interfaces = useAppStore((store) => store.interfaces)
  const homeDir = useAppStore((store) => store.homeDir)
  const destinationDir = useAppStore((store) => store.destinationDir)
  const defaultDestinationDir = useAppStore((store) => store.defaultDestinationDir)
  const networkPreferences = useAppStore((store) => store.networkPreferences)
  const networkVisual = useNetworkVisuals()
  const usage = useNetworkUsage(true)
  const freeSpace = useFreeSpace(destinationDir)

  const [text, setText] = useState('')
  // The IDM-style wildcard: a link with a * where the number goes, and the numbers to put there.
  const [wildcard, setWildcard] = useState({ url: '', from: '1', to: '10', pad: '0' })
  // null while links are still being typed; a list once they've been sent to be checked.
  const [rows, setRows] = useState<Row[] | null>(null)
  const [oneOffDir, setOneOffDir] = useState<string | null>(null)
  const [deselected, setDeselected] = useState<string[]>(() =>
    Object.entries(useAppStore.getState().networkPreferences)
      .filter(([, preference]) => preference.off)
      .map(([id]) => id)
  )
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failures, setFailures] = useState<string[]>([])
  // Bumped to throw away the answers of a check that's no longer wanted.
  const run = useRef(0)
  useEffect(
    () => () => {
      run.current++
    },
    []
  )

  const parsed = parseBatchLinks(text)
  const wildcardLinks = expandWildcard(
    wildcard.url,
    Number(wildcard.from),
    Number(wildcard.to),
    Number(wildcard.pad) || 0
  )
  const addWildcardLinks = (): void => {
    if (wildcardLinks.length === 0) return
    setText((now) => `${now.trim()}${now.trim() ? '\n' : ''}${wildcardLinks.join('\n')}\n`)
    setWildcard((now) => ({ ...now, url: '' }))
  }
  const folder = oneOffDir ?? destinationDir

  const updateRow = (token: number, index: number, row: Row): void => {
    if (run.current !== token) return
    setRows((now) => (now ? now.map((entry, i) => (i === index ? row : entry)) : now))
  }

  const check = (): void => {
    const urls = parsed.links
    if (urls.length === 0) return
    const token = ++run.current
    setFailures([])
    setRows(urls.map((url) => ({ url, status: 'checking', include: true })))
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < urls.length && run.current === token) {
        const index = next++
        const url = urls[index]
        try {
          const result = await window.plexo.probeUrl(url)
          updateRow(
            token,
            index,
            result.kind === 'nzb'
              ? {
                  url,
                  status: 'error',
                  include: false,
                  message: 'NZB files are added one at a time, from New download.'
                }
              : { url, status: 'ready', include: true, result }
          )
        } catch (error) {
          updateRow(token, index, {
            url,
            status: 'error',
            include: false,
            message: describeError(error)
          })
        }
      }
    }
    for (let i = 0; i < Math.min(PROBE_CONCURRENCY, urls.length); i++) void worker()
  }

  const back = (): void => {
    run.current++
    setRows(null)
    setFailures([])
  }

  const toggleRow = (index: number): void =>
    setRows((now) =>
      now
        ? now.map((row, i) =>
            i === index && row.status === 'ready' ? { ...row, include: !row.include } : row
          )
        : now
    )

  const readyRows = rows?.filter((row) => row.status === 'ready') ?? []
  const chosen = readyRows.filter((row) => row.include)
  const checking = rows?.filter((row) => row.status === 'checking').length ?? 0
  const failed = rows?.filter((row) => row.status === 'error').length ?? 0
  const allSizesKnown = chosen.every((row) => row.result.totalBytes !== null)
  const totalBytes = chosen.reduce((sum, row) => sum + (row.result.totalBytes ?? 0), 0)
  const hasInsufficientSpace = freeSpace !== null && totalBytes > 0 && totalBytes > freeSpace

  const isReached = (id: string): boolean => {
    const dataLimit = networkPreferences[id]?.dataLimit
    return dataLimit !== undefined && (usage[id] ?? 0) >= dataLimit
  }
  const availableIds = interfaces.map((iface) => iface.id).filter((id) => !isReached(id))
  const selectedIds = availableIds.filter((id) => !deselected.includes(id))

  const toggleInterface = (id: string): void => {
    if (isReached(id)) return
    setDeselected((prev) => {
      if (prev.includes(id)) return prev.filter((entry) => entry !== id)
      const remaining = availableIds.filter((other) => !prev.includes(other) && other !== id)
      return remaining.length === 0 ? prev : [...prev, id]
    })
  }

  const browse = async (): Promise<void> => {
    const picked = await window.plexo.chooseDestinationFolder(folder)
    if (!picked) return
    if (defaultDestinationDir) setOneOffDir(picked)
    else useAppStore.getState().setDestinationDir(picked)
  }

  const starting = progress !== null
  const canStart =
    rows !== null &&
    chosen.length > 0 &&
    selectedIds.length > 0 &&
    Boolean(folder) &&
    !hasInsufficientSpace &&
    !starting

  const start = async (): Promise<void> => {
    if (!canStart) return
    // Anything still being checked is left out: a slow magnet link shouldn't hold the rest up.
    run.current++
    const picked = chosen.slice()
    const names = uniqueFileNames(picked.map((row) => row.result.suggestedFileName))
    setFailures([])
    setProgress({ done: 0, total: picked.length })
    const errors: string[] = []
    const startedUrls = new Set<string>()
    for (let i = 0; i < picked.length; i++) {
      const { result } = picked[i]
      const common = {
        url: result.finalUrl,
        destinationDir: folder,
        suggestedFileName: names[i],
        totalBytes: result.totalBytes ?? 0,
        supportsRanges: result.supportsRanges && result.totalBytes !== null,
        interfaceIds:
          result.supportsRanges && result.totalBytes !== null
            ? selectedIds
            : selectedIds.slice(0, 1),
        etag: result.etag,
        lastModified: result.lastModified
      }
      const request: StartDownloadRequest | null =
        result.kind === 'torrent'
          ? { ...common, kind: 'torrent', infoHash: result.torrent.infoHash }
          : result.kind === 'http'
            ? { ...common, kind: 'http', requestedUrl: result.requestedUrl }
            : null
      try {
        if (!request) throw new Error('This kind of link can’t be added in a batch.')
        await window.plexo.startDownload(request)
        startedUrls.add(picked[i].url)
      } catch (error) {
        errors.push(`${names[i]}: ${describeError(error)}`)
      }
      setProgress({ done: i + 1, total: picked.length })
    }
    // Remembered for the next download, like New download does for one.
    for (const id of availableIds) {
      const off = !selectedIds.includes(id)
      if (off !== Boolean(networkPreferences[id]?.off)) {
        useAppStore.getState().setNetworkPreference(id, { off: off || undefined })
      }
    }
    setProgress(null)
    if (errors.length === 0) {
      onDone()
      return
    }
    // Only what didn't start stays listed, to be looked at or tried again.
    setRows((now) => (now ? now.filter((row) => !startedUrls.has(row.url)) : now))
    setFailures(errors)
  }

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        if (rows === null) check()
        else void start()
      }}
    >
      <div className="flex items-center gap-2 border-b-[0.5px] border-border py-3 pr-3 pl-5">
        {rows !== null && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Back to the links"
            disabled={starting}
            onClick={back}
          >
            <ArrowLeft />
          </Button>
        )}
        <DialogTitle className="flex-1 py-1 text-[16px] font-semibold">Batch download</DialogTitle>
      </div>

      {rows === null ? (
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
          <Textarea
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={
              'Paste links, one per line:\nhttps://example.com/file1.zip\nhttps://example.com/file2.zip'
            }
            spellCheck={false}
            aria-label="Links"
            className="max-h-64 min-h-40 font-mono text-[12.5px]"
          />
          <fieldset className="flex flex-col gap-2 rounded-lg border-[0.5px] border-border p-3">
            <legend className="px-1 text-[12px] font-medium text-[var(--text-secondary)]">
              Numbered files: use * for the number
            </legend>
            <input
              type="text"
              value={wildcard.url}
              onChange={(event) => setWildcard((now) => ({ ...now, url: event.target.value }))}
              placeholder="https://example.com/photos/img*.jpg"
              spellCheck={false}
              aria-label="Link with a * wildcard"
              className="h-8 min-w-0 rounded-[9px] border border-input bg-[var(--input-bg)] px-3 font-mono text-[12.5px] outline-none focus:border-ring"
            />
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--text-secondary)]">
              {(
                [
                  ['from', 'From'],
                  ['to', 'To'],
                  ['pad', 'Digits']
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-1.5">
                  {label}
                  <input
                    type="number"
                    min={0}
                    value={wildcard[key]}
                    onChange={(event) =>
                      setWildcard((now) => ({ ...now, [key]: event.target.value }))
                    }
                    className="h-8 w-20 rounded-[9px] border border-input bg-[var(--input-bg)] px-2 font-mono text-[12.5px] outline-none focus:border-ring"
                  />
                </label>
              ))}
              <span className="font-mono text-[11px] text-muted-foreground">
                Digits 3 gives 001, 002…
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="ml-auto"
                disabled={wildcardLinks.length === 0}
                onClick={addWildcardLinks}
              >
                {wildcardLinks.length > 0 ? `Add ${wildcardLinks.length} links` : 'Add links'}
              </Button>
            </div>
            {wildcardLinks.length > 0 && (
              <div className="truncate font-mono text-[11px] text-muted-foreground">
                {wildcardLinks[0]}
                {wildcardLinks.length > 1 && ` … ${wildcardLinks[wildcardLinks.length - 1]}`}
              </div>
            )}
          </fieldset>
          <div className="text-[12px] leading-snug text-muted-foreground">
            You can also write a range straight in a link:{' '}
            <span className="font-mono">https://example.com/photo[001-050].jpg</span>
          </div>
          <div className="font-mono text-[11.5px] text-muted-foreground">
            {parsed.links.length === 0
              ? 'No links yet'
              : `${parsed.links.length} ${parsed.links.length === 1 ? 'link' : 'links'} found`}
          </div>
          {parsed.truncated && (
            <div className="flex items-start gap-2 text-[12px] leading-snug text-[var(--color-usb-text)]">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />A batch takes up to{' '}
              {MAX_BATCH_LINKS} links. The rest were left out.
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto px-5 py-4">
          <ul className="flex max-h-64 min-h-0 flex-col overflow-y-auto rounded-lg border-[0.5px] border-border">
            {rows.map((row, index) => (
              <li
                key={row.url}
                className="flex items-center gap-2.5 border-b-[0.5px] border-border px-3 py-1.5 last:border-b-0"
              >
                {row.status === 'checking' ? (
                  <Loader2
                    aria-label="Checking"
                    className="size-4 shrink-0 animate-spin text-muted-foreground"
                  />
                ) : row.status === 'ready' ? (
                  <Checkbox
                    checked={row.include}
                    onCheckedChange={() => toggleRow(index)}
                    disabled={starting}
                    aria-label={`Download ${row.result.suggestedFileName}`}
                  />
                ) : (
                  <AlertTriangle
                    aria-label="Failed"
                    className="size-4 shrink-0 text-[var(--color-danger)]"
                  />
                )}
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md border-[0.5px] border-border bg-card font-mono text-[9px] font-semibold text-muted-foreground">
                  {row.status === 'ready'
                    ? fileExtensionBadge(row.result.suggestedFileName)
                    : '···'}
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[13px] font-medium">
                    {row.status === 'ready' ? row.result.suggestedFileName : row.url}
                  </span>
                  <span
                    className={cn(
                      'truncate font-mono text-[11px]',
                      row.status === 'error'
                        ? 'text-[var(--color-danger)]'
                        : 'text-muted-foreground'
                    )}
                  >
                    {row.status === 'checking'
                      ? 'Checking…'
                      : row.status === 'error'
                        ? row.message
                        : [
                            row.result.totalBytes !== null
                              ? formatBytes(row.result.totalBytes)
                              : 'size unknown',
                            row.result.kind === 'torrent' && 'torrent',
                            row.result.kind === 'http' &&
                              !(row.result.supportsRanges && row.result.totalBytes !== null) &&
                              'one connection'
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div className="font-mono text-[11.5px] text-muted-foreground">
            {[
              `${chosen.length} of ${rows.length} selected`,
              chosen.length > 0 &&
                (allSizesKnown ? formatBytes(totalBytes) : `${formatBytes(totalBytes)}+`),
              failed > 0 && `${failed} can’t be downloaded`,
              checking > 0 && `${checking} still checking, skipped if you start now`
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>

          <div className="flex items-center gap-3">
            <div className={labelClass}>Save to</div>
            <div className="flex min-w-0 flex-1 items-baseline gap-2 truncate font-mono text-[12.5px]">
              <span className="truncate">{toDisplayPath(folder, homeDir)}</span>
              {freeSpace !== null && (
                <span
                  className={cn(
                    'shrink-0 text-[11.5px] tabular-nums',
                    hasInsufficientSpace
                      ? 'font-medium text-[var(--color-danger)]'
                      : 'text-muted-foreground'
                  )}
                >
                  ({formatBytes(freeSpace)} free)
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={starting}
              onClick={browse}
            >
              Change
            </Button>
          </div>

          <div className="flex items-start gap-3">
            <div className={cn(labelClass, 'pt-1.5')}>Networks</div>
            <div
              role="group"
              aria-label="Networks"
              className="flex min-w-0 flex-1 flex-wrap gap-1.5"
            >
              {interfaces.map((iface) => {
                const visual = networkVisual(iface.id, iface.kind, iface.displayName)
                const selected = selectedIds.includes(iface.id)
                const reached = isReached(iface.id)
                return (
                  <button
                    key={iface.id}
                    type="button"
                    aria-pressed={selected}
                    aria-disabled={reached || undefined}
                    disabled={starting}
                    title={reached ? 'Data limit reached' : undefined}
                    onClick={() => toggleInterface(iface.id)}
                    className={cn(
                      'inline-flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] transition-colors',
                      selected
                        ? 'border-transparent'
                        : 'border-border text-[var(--text-secondary)] opacity-70',
                      reached && 'cursor-not-allowed line-through opacity-50'
                    )}
                    style={
                      selected ? { background: visual.bg, borderColor: visual.border } : undefined
                    }
                  >
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ background: visual.solid }}
                    />
                    <span className="truncate">{visual.name}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {hasInsufficientSpace && (
            <div
              role="alert"
              className="flex items-start gap-2 text-[12px] leading-snug text-[var(--color-danger)]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              Not enough disk space: these downloads need {formatBytes(totalBytes)}, but only{' '}
              {formatBytes(freeSpace)} is free on this drive.
            </div>
          )}
          {failures.length > 0 && (
            <div
              role="alert"
              className="flex flex-col gap-1 text-[12px] leading-snug text-[var(--color-danger)]"
            >
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="size-3.5 shrink-0" />
                {failures.length} could not be started:
              </div>
              <ul className="ml-5 max-h-24 list-disc overflow-y-auto font-mono text-[11px]">
                {failures.map((failure) => (
                  <li key={failure}>{failure}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center gap-2 border-t-[0.5px] border-border px-4 py-2">
        <div className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground">
          {starting && (
            <span className="inline-flex items-center gap-1.5">
              <Check className="size-3.5" />
              Added {progress.done} of {progress.total}
            </span>
          )}
        </div>
        <Button type="button" variant="secondary" disabled={starting} onClick={onDone}>
          Cancel
        </Button>
        {rows === null ? (
          <Button type="submit" disabled={parsed.links.length === 0}>
            {parsed.links.length > 1 ? `Check ${parsed.links.length} links` : 'Check links'}
          </Button>
        ) : (
          <Button type="submit" disabled={!canStart}>
            {starting
              ? 'Starting'
              : chosen.length > 0
                ? `Download ${chosen.length} ${chosen.length === 1 ? 'file' : 'files'}`
                : 'Download'}
          </Button>
        )}
      </div>
    </form>
  )
}
