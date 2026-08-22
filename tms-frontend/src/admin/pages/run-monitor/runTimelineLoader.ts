import type {
  RunObserverListResponse,
  RunObserverQuery,
  RunObserverRun,
} from './runMonitorTypes'

type FetchRunPage = (query: RunObserverQuery) => Promise<RunObserverListResponse>

const timelinePageSize = 100
const timelineConcurrency = 4

/** Load every run in the selected day without creating an unbounded request burst. */
export async function fetchCompleteRunTimeline(
  fetchPage: FetchRunPage,
  query: Omit<RunObserverQuery, 'page' | 'pageSize'>,
  isCurrent: () => boolean = () => true,
): Promise<RunObserverRun[]> {
  const first = await fetchPage({ ...query, page: 1, pageSize: timelinePageSize })
  const runs = first.items.slice()
  const pageCount = Math.max(1, Math.ceil(first.total / timelinePageSize))

  for (let page = 2; page <= pageCount && isCurrent(); page += timelineConcurrency) {
    const pageNumbers = Array.from(
      { length: Math.min(timelineConcurrency, pageCount - page + 1) },
      (_, index) => page + index,
    )
    const responses = await Promise.all(pageNumbers.map((pageNumber) => (
      fetchPage({ ...query, page: pageNumber, pageSize: timelinePageSize })
    )))
    responses.forEach((response) => runs.push(...response.items))
  }

  return mergeRunTimeline([], runs)
}

/** Merge a small live snapshot into the full-day baseline without losing earlier hours. */
export function mergeRunTimeline(
  baseline: readonly RunObserverRun[],
  latest: readonly RunObserverRun[],
): RunObserverRun[] {
  const unique = new Map<string, RunObserverRun>()
  baseline.forEach((run) => unique.set(runIdentity(run), run))
  latest.forEach((run) => unique.set(runIdentity(run), run))
  return [...unique.values()]
}

function runIdentity(run: RunObserverRun): string {
  if (run.canonicalRunKey) return run.canonicalRunKey
  return `${run.sourceSystem}\u0000${run.environment}\u0000${run.runId}`
}
