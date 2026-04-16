import { useAction, useMutation, useQuery } from 'convex/react'
import { api } from '../convex/_generated/api'
import { Button } from '@/components/ui/button'
import { BulletinSpinner } from '@/components/bulletin-spinner'
import './App.css'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { useEffect, useMemo, useState } from 'react'
import { GeoJSON, MapContainer, TileLayer } from 'react-leaflet'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from 'recharts'
import type { Layer } from 'leaflet'

function SetupConvex() {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 p-8">
      <div className="text-center space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">SATX-Data</h1>
        <p className="text-muted-foreground max-w-md">
          Vite · Bun · TypeScript · Convex · shadcn. Backend schema matches{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-sm">
            convex-typescript-spec.md
          </code>
          .
        </p>
      </div>
      <div className="rounded-lg border bg-card p-4 text-left text-sm max-w-lg space-y-2">
        <p className="font-medium">Connect Convex</p>
        <p className="text-muted-foreground">
          From <code className="rounded bg-muted px-1">web/</code>, run{' '}
          <code className="rounded bg-muted px-1">bunx convex dev</code> and sign
          in. The CLI will create a dev deployment and set{' '}
          <code className="rounded bg-muted px-1">VITE_CONVEX_URL</code> in{' '}
          <code className="rounded bg-muted px-1">.env.local</code>.
        </p>
      </div>
    </div>
  )
}

type Page =
  | 'insights'
  | 'crime-dashboard'
  | 'arrests-dashboard'
  | 'calls-dashboard'
  | 'crimes'
  | 'arrests'
  | 'calls'

type PaginationItem = number | 'ellipsis'

type InsightAreaTotals = {
  crimes: number
  arrests: number
  calls: number
}

type InsightDailyTotals = {
  crimes: number
  arrests: number
}

type InsightFinding = {
  type: string
  text: string
}

type TrendingCrimeRow = {
  type: string
  recent: number
  previous: number | null
  change: number | null
}

function mapFillColor(count: number, minCount: number, maxCount: number): string {
  if (maxCount <= minCount) return '#facc15'
  const t = Math.max(0, Math.min(1, (count - minCount) / (maxCount - minCount)))
  if (t <= 0.5) {
    const localT = t / 0.5
    const r = Math.round(34 + (253 - 34) * localT)
    const g = Math.round(197 + (224 - 197) * localT)
    const b = Math.round(94 + (71 - 94) * localT)
    return `rgb(${r}, ${g}, ${b})`
  }
  const localT = (t - 0.5) / 0.5
  const r = Math.round(253 + (239 - 253) * localT)
  const g = Math.round(224 + (68 - 224) * localT)
  const b = Math.round(71 + (68 - 71) * localT)
  return `rgb(${r}, ${g}, ${b})`
}

function getPaginationItems(currentPage: number, totalPages: number): PaginationItem[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  if (currentPage <= 4) {
    return [1, 2, 3, 4, 5, 'ellipsis', totalPages]
  }

  if (currentPage >= totalPages - 3) {
    return [
      1,
      'ellipsis',
      totalPages - 4,
      totalPages - 3,
      totalPages - 2,
      totalPages - 1,
      totalPages,
    ]
  }

  return [
    1,
    'ellipsis',
    currentPage - 1,
    currentPage,
    currentPage + 1,
    'ellipsis',
    totalPages,
  ]
}

function formatStat(value: number, maximumFractionDigits = 1): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits }).format(value)
}

function formatPercent(value: number, maximumFractionDigits = 1): string {
  return `${formatStat(value, maximumFractionDigits)}%`
}

function movingAverage(values: number[], windowSize = 7): Array<number | null> {
  if (windowSize <= 1) return values
  const result: Array<number | null> = []
  let rollingSum = 0
  for (let i = 0; i < values.length; i += 1) {
    rollingSum += values[i] ?? 0
    if (i >= windowSize) {
      rollingSum -= values[i - windowSize] ?? 0
    }
    if (i >= windowSize - 1) {
      result.push(Number((rollingSum / windowSize).toFixed(1)))
    } else {
      result.push(null)
    }
  }
  return result
}

function DataTable({
  headers,
  rows,
}: {
  headers: string[]
  rows: Array<Array<string | number | null | undefined>>
}) {
  return (
    <div className="table-shell overflow-auto">
      <table className="bulletin-data-table w-full text-sm">
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} className="p-2 text-left font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={idx} className="border-t">
              {row.map((cell, cellIdx) => (
                <td key={cellIdx} className="p-2">
                  {String(cell ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type ArrestFilters = {
  offense: string
  severity: string
  service_area: string
  zip_code: string
  date_from: string
  date_to: string
  search: string
}

const initialArrestFilters: ArrestFilters = {
  offense: '',
  severity: '',
  service_area: '',
  zip_code: '',
  date_from: '',
  date_to: '',
  search: '',
}

type CrimeFilters = {
  crime_type: string
  crime_against: string
  service_area: string
  zip_code: string
  date_from: string
  date_to: string
  search: string
}

const initialCrimeFilters: CrimeFilters = {
  crime_type: '',
  crime_against: '',
  service_area: '',
  zip_code: '',
  date_from: '',
  date_to: '',
  search: '',
}

type CallsFilters = {
  problem: string
  priority: string
  call_type: string
  service_area: string
  postal_code: string
  date_from: string
  date_to: string
  search: string
}

const initialCallsFilters: CallsFilters = {
  problem: '',
  priority: '',
  call_type: '',
  service_area: '',
  postal_code: '',
  date_from: '',
  date_to: '',
  search: '',
}

const severityPalette = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
  'var(--color-chart-5)',
]

const ingestSourceLabels: Record<string, string> = {
  crimes: 'Crimes Refresh',
  arrests: 'Arrests Refresh',
  calls: 'Calls Refresh',
  crimes_backfill: 'Crimes Backfill',
  arrests_backfill: 'Arrests Backfill',
}

function ConnectedHome() {
  const [page, setPage] = useState<Page>('insights')
  const [days, setDays] = useState<30 | 60 | 90>(30)
  const [activeInsightMetric, setActiveInsightMetric] = useState<
    'incidents' | 'crime-rate' | 'arrests' | 'clearance'
  >('incidents')
  const [listPage, setListPage] = useState(1)
  const [isIngestPanelOpen, setIsIngestPanelOpen] = useState(false)
  const [crimeFetchYear, setCrimeFetchYear] = useState(new Date().getUTCFullYear())
  const [isCrimeFetchLaunching, setIsCrimeFetchLaunching] = useState(false)
  const [isCallsFetchLaunching, setIsCallsFetchLaunching] = useState(false)
  const [isCallsFetchStopping, setIsCallsFetchStopping] = useState(false)
  const [isArrestsFetchLaunching, setIsArrestsFetchLaunching] = useState(false)
  const [callsFetchDays, setCallsFetchDays] = useState<30 | 60 | 90>(30)
  const [arrestsFetchDays, setArrestsFetchDays] = useState<30 | 60 | 90>(30)
  const [arrestFilters, setArrestFilters] = useState<ArrestFilters>(initialArrestFilters)
  const [crimeFilters, setCrimeFilters] = useState<CrimeFilters>(initialCrimeFilters)
  const [callsFilters, setCallsFilters] = useState<CallsFilters>(initialCallsFilters)
  const [arrestClientCounts, setArrestClientCounts] = useState<Record<string, number>>({})
  const wantsInsights = page === 'insights'
  const wantsCrimeDashboard = page === 'crime-dashboard'
  const wantsArrestDashboard = page === 'arrests-dashboard'
  const wantsCallsDashboard = page === 'calls-dashboard'
  const wantsCrimesList = page === 'crimes'
  const wantsArrestsList = page === 'arrests'
  const wantsCallsList = page === 'calls'
  const ping = useQuery(api.health.ping)
  const launchCrimeBackfill = useAction(api.ingest.bootstrapCrimesBackfill)
  const refreshDataset = useAction(api.ingest.refreshDataset)
  const seedZipBoundaries = useMutation(api.stats.seedZipBoundaries)
  const stopCrimeBackfill = useMutation(api.ingest.stopCrimesBackfill)
  const stopArrestsBackfill = useMutation(api.ingest.stopArrestsBackfill)
  const stopCallsRefresh = useMutation(api.ingest.stopCallsRefresh)
  const startCrimeBackfill = useMutation(api.ingest.startCrimesBackfill)
  const crimeBackfillControl = useQuery(api.ingest.getIngestControlStatus, {
    key: 'crimes_backfill',
  })
  const ingestRuns = useQuery(api.ingest.getIngestRuns)
  const insights = useQuery(api.insights.getCombinedInsights, wantsInsights ? { days } : 'skip')
  const multi = useQuery(api.insights.getMultiPeriodInsights, wantsInsights ? {} : 'skip')
  const crimeStats = useQuery(api.stats.getCrimeStats, wantsCrimeDashboard ? { days } : 'skip')
  const crimeZipMap = useQuery(api.stats.getCrimeZipMap, wantsCrimeDashboard ? { days } : 'skip')
  const arrestStats = useQuery(api.stats.getArrestStats, wantsArrestDashboard ? { days } : 'skip')
  const callStats = useQuery(api.stats.getCallsStats, wantsCallsDashboard ? { days } : 'skip')
  const crimes = useQuery(
    api.stats.getCrimesList,
    wantsCrimesList
      ? {
          days,
          page: listPage,
          per_page: 50,
          filters: Object.fromEntries(
            Object.entries(crimeFilters).filter(([, value]) => value.trim().length > 0),
          ),
        }
      : 'skip',
  )
  const crimeFilterOptions = useQuery(
    api.stats.getCrimesFilterOptions,
    wantsCrimesList ? { days } : 'skip',
  )
  const arrestFilterOptions = useQuery(
    api.stats.getArrestsFilterOptions,
    wantsArrestsList ? { days } : 'skip',
  )
  const arrests = useQuery(
    api.stats.getArrestsList,
    wantsArrestsList
      ? {
          days,
          page: listPage,
          per_page: 50,
          filters: Object.fromEntries(
            Object.entries(arrestFilters).filter(([, value]) => value.trim().length > 0),
          ),
        }
      : 'skip',
  )
  const calls = useQuery(
    api.stats.getCallsList,
    wantsCallsList
      ? {
          days,
          page: listPage,
          per_page: 50,
          filters: Object.fromEntries(
            Object.entries(callsFilters).filter(([, value]) => value.trim().length > 0),
          ),
        }
      : 'skip',
  )
  const callsFilterOptions = useQuery(
    api.stats.getCallsFilterOptions,
    wantsCallsList ? { days } : 'skip',
  )
  const arrestFilterKey = useMemo(
    () =>
      JSON.stringify({
        days,
        filters: Object.fromEntries(
          Object.entries(arrestFilters).filter(([, value]) => value.trim().length > 0),
        ),
      }),
    [days, arrestFilters],
  )

  const navItems: Array<{ id: Page; label: string }> = useMemo(
    () => [
      { id: 'insights', label: 'Insights' },
      { id: 'crime-dashboard', label: 'Crime Dashboard' },
      { id: 'arrests-dashboard', label: 'Arrests Dashboard' },
      { id: 'calls-dashboard', label: 'Calls Dashboard' },
      { id: 'crimes', label: 'Browse Crimes' },
      { id: 'arrests', label: 'Browse Arrests' },
      { id: 'calls', label: 'Browse Calls' },
    ],
    [],
  )

  const topKpi = insights
    ? [
        ['Total Incidents', insights.total_incidents],
        ['Daily Crime Rate', insights.daily_crime_rate ?? insights.safety_components.daily_rate],
        ['Daily Arrests', insights.daily_arrest_rate ?? Number((insights.total_arrests / days).toFixed(1))],
        ['Clearance Rate', `${insights.arrest_rate.toFixed(1)}%`],
      ]
    : []

  const felonyRate =
    arrestStats && arrestStats.total_arrests > 0
      ? (arrestStats.felony_arrests / arrestStats.total_arrests) * 100
      : 0

  const offenseChartData = (arrestStats?.arrests_by_offense ?? []).map(([offense, arrestsCount]) => ({
    offense: offense.length > 30 ? `${offense.slice(0, 30)}…` : offense,
    arrests: arrestsCount,
  }))

  const severityChartData = (arrestStats?.arrests_by_severity ?? []).map(([severity, arrestsCount]) => ({
    severity,
    arrests: arrestsCount,
  }))

  const areaChartData = (arrestStats?.arrests_by_area ?? []).map(([area, arrestsCount]) => ({
    area,
    arrests: arrestsCount,
  }))

  const trendChartData = (arrestStats?.daily_trend ?? []).map(([date, arrestsCount]) => ({
    date,
    arrests: arrestsCount,
  }))

  const violentCrimeRate =
    crimeStats && crimeStats.total_crimes > 0
      ? (crimeStats.violent_crimes / crimeStats.total_crimes) * 100
      : 0

  const crimeTypeChartData = (crimeStats?.crimes_by_type ?? []).map(([type, crimesCount]) => ({
    type: type.length > 30 ? `${type.slice(0, 30)}…` : type,
    crimes: crimesCount,
  }))

  const crimeCategoryChartData = (crimeStats?.crimes_by_category ?? []).map(
    ([category, crimesCount]) => ({
      category,
      crimes: crimesCount,
    }),
  )

  const crimeAreaChartData = (crimeStats?.crimes_by_area ?? []).map(([area, crimesCount]) => ({
    area,
    crimes: crimesCount,
  }))

  const crimeTrendChartData = (crimeStats?.daily_trend ?? []).map(([date, crimesCount]) => ({
    date,
    crimes: crimesCount,
  }))

  const emergencyCallRate =
    callStats && callStats.total_calls > 0 ? (callStats.emergency_calls / callStats.total_calls) * 100 : 0

  const problemChartData = (callStats?.calls_by_problem ?? []).map(([problem, callsCount]) => ({
    problem: problem.length > 28 ? `${problem.slice(0, 28)}…` : problem,
    calls: callsCount,
  }))

  const priorityChartData = (callStats?.calls_by_priority ?? []).map(([priority, callsCount]) => ({
    priority: priority.startsWith('Priority') ? priority : `Priority ${priority}`,
    calls: callsCount,
  }))

  const callTypeChartData = (callStats?.calls_by_type ?? []).map(([type, callsCount]) => ({
    type,
    calls: callsCount,
  }))

  const callAreaChartData = (callStats?.calls_by_area ?? []).map(([area, callsCount]) => ({
    area,
    calls: callsCount,
  }))

  const callTrendChartData = (callStats?.daily_trend ?? []).map(([date, callsCount]) => ({
    date,
    calls: callsCount,
  }))

  const callDispositionChartData = (callStats?.calls_by_disposition ?? []).map(
    ([disposition, callsCount]) => ({
      disposition,
      calls: callsCount,
    }),
  )

  const crimeMapFeatureCollection = (crimeZipMap?.feature_collection ?? {
    type: 'FeatureCollection',
    features: [],
  }) as unknown as GeoJSON.GeoJsonObject
  const crimeMapLayerKey = useMemo(
    () =>
      `crime-zips-${days}-${crimeZipMap?.total_features ?? 0}-${crimeZipMap?.max_count ?? 0}-${crimeZipMap?.min_count ?? 0}`,
    [days, crimeZipMap?.total_features, crimeZipMap?.max_count, crimeZipMap?.min_count],
  )
  const crimeMapMidpoint = useMemo(() => {
    const min = crimeZipMap?.min_count ?? 0
    const max = crimeZipMap?.max_count ?? 0
    if (max <= min) return min
    return Math.round((min + max) / 2)
  }, [crimeZipMap?.min_count, crimeZipMap?.max_count])

  useEffect(() => {
    if (!wantsCrimeDashboard || !crimeZipMap?.needs_seed) return
    let cancelled = false

    const seed = async () => {
      const response = await fetch('/satx_crime_zip_codes.geojson')
      if (!response.ok) return
      const raw = (await response.json()) as {
        features?: Array<{
          properties?: Record<string, unknown>
          geometry?: Record<string, unknown>
        }>
      }
      const allFeatures = (raw.features ?? [])
        .map((feature) => {
          const zipCode = String(feature.properties?.ZCTA5CE10 ?? '').trim()
          if (!zipCode || !feature.geometry) return null
          return {
            zip_code: zipCode,
            properties: feature.properties ?? {},
            geometry: feature.geometry,
          }
        })
        .filter(
          (
            feature,
          ): feature is {
            zip_code: string
            properties: Record<string, unknown>
            geometry: Record<string, unknown>
          } => feature !== null,
        )

      const chunkSize = 20
      for (let i = 0; i < allFeatures.length; i += chunkSize) {
        if (cancelled) return
        await seedZipBoundaries({ features: allFeatures.slice(i, i + chunkSize) })
      }
    }

    void seed()
    return () => {
      cancelled = true
    }
  }, [wantsCrimeDashboard, crimeZipMap?.needs_seed, seedZipBoundaries])

  useEffect(() => {
    setListPage(1)
  }, [days, page, arrestFilters, crimeFilters, callsFilters])

  useEffect(() => {
    if (!wantsArrestsList || !arrests) return
    const pageSize = 50
    const lowerBound = Math.max(0, (listPage - 1) * pageSize + (arrests.rows?.length ?? 0))
    const derivedCount = typeof arrests.total === 'number' ? arrests.total : lowerBound
    setArrestClientCounts((prev) => {
      const existing = prev[arrestFilterKey] ?? 0
      if (derivedCount <= existing) return prev
      return { ...prev, [arrestFilterKey]: derivedCount }
    })
  }, [wantsArrestsList, arrests, listPage, arrestFilterKey])

  const arrestCountLabel = useMemo(() => {
    if (typeof arrests?.total === 'number') {
      return `${arrests.total.toLocaleString()} total records`
    }
    const inMemoryCount = arrestClientCounts[arrestFilterKey] ?? 0
    if (inMemoryCount > 0) {
      return `At least ${inMemoryCount.toLocaleString()} records loaded`
    }
    return 'Loading records...'
  }, [arrests?.total, arrestClientCounts, arrestFilterKey])

  const handleArrestFilterChange = (key: keyof ArrestFilters, value: string) => {
    setArrestFilters((prev) => ({ ...prev, [key]: value }))
  }

  const handleCrimeFilterChange = (key: keyof CrimeFilters, value: string) => {
    setCrimeFilters((prev) => ({ ...prev, [key]: value }))
  }

  const handleCallsFilterChange = (key: keyof CallsFilters, value: string) => {
    setCallsFilters((prev) => ({ ...prev, [key]: value }))
  }

  const handleLaunchCrimeFetch = async () => {
    if (!Number.isInteger(crimeFetchYear) || crimeFetchYear < 2010 || crimeFetchYear > 2100) return
    setIsCrimeFetchLaunching(true)
    try {
      await launchCrimeBackfill({ year: crimeFetchYear })
    } finally {
      setIsCrimeFetchLaunching(false)
    }
  }

  const handleStopCrimeFetch = async () => {
    await stopCrimeBackfill({})
  }

  const handleRefreshCalls = async () => {
    setIsCallsFetchLaunching(true)
    try {
      await refreshDataset({ dataset: 'calls', days: callsFetchDays, fetchAll: false })
    } finally {
      setIsCallsFetchLaunching(false)
    }
  }

  const handleStopCallsRefresh = async () => {
    setIsCallsFetchStopping(true)
    try {
      await stopCallsRefresh({})
    } finally {
      setIsCallsFetchStopping(false)
    }
  }

  const handleRefreshArrests = async () => {
    setIsArrestsFetchLaunching(true)
    try {
      await refreshDataset({ dataset: 'arrests', days: arrestsFetchDays, fetchAll: false })
    } finally {
      setIsArrestsFetchLaunching(false)
    }
  }

  const handleResumeCrimeFetch = async () => {
    await startCrimeBackfill({})
  }

  const canGoNext =
    page === 'arrests'
      ? Boolean(arrests?.has_more)
      : page === 'crimes'
        ? listPage < (crimes?.total_pages ?? 1)
        : page === 'calls'
          ? listPage < (calls?.total_pages ?? 1)
          : false

  const totalPages = useMemo(() => {
    if (page === 'crimes') return Math.max(1, crimes?.total_pages ?? 1)
    if (page === 'calls') return Math.max(1, calls?.total_pages ?? 1)
    if (page === 'arrests') {
      const knownTotal = arrests?.total_pages ?? (typeof arrests?.total === 'number' ? Math.ceil(arrests.total / 50) : 0)
      if (knownTotal && knownTotal > 0) return knownTotal
      return canGoNext ? listPage + 1 : listPage
    }
    return 1
  }, [page, crimes?.total_pages, calls?.total_pages, arrests?.total_pages, arrests?.total, canGoNext, listPage])

  const paginationItems = useMemo(
    () => getPaginationItems(listPage, Math.max(listPage, totalPages)),
    [listPage, totalPages],
  )

  const showPagination = page === 'crimes' || page === 'arrests' || page === 'calls'
  const canLaunchCrimeFetch = Number.isInteger(crimeFetchYear) && crimeFetchYear >= 2010 && crimeFetchYear <= 2100
  const crimeFetchStatusLabel = crimeBackfillControl?.enabled === false ? 'Paused' : 'Running'
  const runsBySource = useMemo(() => {
    const bySource: Record<
      string,
      {
        source: string
        status: string
        total_target?: number
        fetched_total: number
        inserted_total: number
        updated_at: number
      }
    > = {}
    for (const run of ingestRuns ?? []) {
      if (!bySource[run.source]) {
        bySource[run.source] = run
      }
    }
    return bySource
  }, [ingestRuns])
  const activeRuns = useMemo(
    () => (ingestRuns ?? []).filter((run) => run.status === 'running'),
    [ingestRuns],
  )
  const currentDateLabel = useMemo(
    () =>
      new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }).format(new Date()),
    [],
  )
  const insightMetricPanels = useMemo(() => {
    if (!insights) return []
    const csiTrend = (multi?.[30]?.csi_trend as number | undefined) ?? 0
    return [
      {
        id: 'incidents' as const,
        label: 'Incidents / Day',
        value: formatStat(insights.total_incidents / Math.max(days, 1), 1),
        tone: 'yellow',
        note: `${formatStat(insights.total_incidents, 0)} incidents in the current ${days}-day file`,
        trend: csiTrend,
        trendLabel: `CSI ${csiTrend >= 0 ? 'up' : 'down'} ${formatPercent(Math.abs(csiTrend))} vs prior window`,
      },
      {
        id: 'crime-rate' as const,
        label: 'Crime Rate',
        value: formatStat(insights.daily_crime_rate ?? insights.safety_components.daily_rate, 1),
        tone: 'ink',
        note: `${formatStat(insights.total_crimes, 0)} crime reports across the active range`,
        trend: ((multi?.[days]?.crime_rate_trend as number | undefined) ?? 0),
        trendLabel: `Rate ${((multi?.[days]?.crime_rate_trend as number | undefined) ?? 0) >= 0 ? 'up' : 'down'} ${formatPercent(
          Math.abs((multi?.[days]?.crime_rate_trend as number | undefined) ?? 0),
        )} vs prior window`,
      },
      {
        id: 'arrests' as const,
        label: 'Daily Arrests',
        value: formatStat(insights.daily_arrest_rate ?? insights.total_arrests / Math.max(days, 1), 1),
        tone: 'gray',
        note: `${formatStat(insights.total_arrests, 0)} arrests logged in the same period`,
      },
      {
        id: 'clearance' as const,
        label: 'Clearance',
        value: formatPercent(insights.arrest_rate, 1),
        tone: 'soft',
        note: 'Arrest rate measured against crime reports in the active file',
      },
    ]
  }, [insights, multi, days])
  const activeInsightPanel =
    insightMetricPanels.find((panel) => panel.id === activeInsightMetric) ?? insightMetricPanels[0]
  const insightPeriodRows = useMemo(
    () =>
      [30, 60, 90].map((period) => {
        const snapshot = multi?.[period]
        return {
          period,
          incidents: snapshot ? snapshot.total_incidents / period : 0,
          crimeRate: snapshot?.daily_crime_rate ?? snapshot?.safety_components?.daily_rate ?? 0,
          crimeRateTrend: snapshot?.crime_rate_trend ?? 0,
          arrests: snapshot?.daily_arrest_rate ?? (snapshot ? snapshot.total_arrests / period : 0),
          clearance: snapshot?.arrest_rate ?? 0,
          csi: snapshot?.safety_components?.crime_severity_index ?? 0,
          csiTrend: snapshot?.csi_trend ?? 0,
        }
      }),
    [multi],
  )
  const insightAreaChartData = useMemo(
    () =>
      (insights?.area_analysis ?? []).slice(0, 6).map(([area, totals]: [string, InsightAreaTotals]) => ({
        area,
        crimes: totals.crimes,
        arrests: totals.arrests,
        calls: totals.calls,
      })),
    [insights],
  )
  const insightTrendChartData = useMemo(
    () => {
      const baseRows: Array<{ date: string; crimes: number; arrests: number }> = (
        insights?.daily_combined ?? []
      ).map(([date, totals]: [string, InsightDailyTotals]) => ({
        date: date.slice(5),
        crimes: totals.crimes,
        arrests: totals.arrests,
      }))
      const crimeMa = movingAverage(baseRows.map((row) => row.crimes), 7)
      const arrestMa = movingAverage(baseRows.map((row) => row.arrests), 7)
      return baseRows.map((row, index) => ({
        ...row,
        crimesMa7: crimeMa[index],
        arrestsMa7: arrestMa[index],
      }))
    },
    [insights],
  )
  const insightHourlyChartData = useMemo(
    () =>
      (insights?.hourly_pattern ?? []).map(([hour, count]: [string, number]) => ({
        hour: `${Number(hour)}:00`,
        calls: count,
      })),
    [insights],
  )
  const insightZipChartData = useMemo(
    () =>
      (insights?.high_risk_zips ?? []).slice(0, 5).map(([zip, score]: [string, number]) => ({
        zip,
        score,
      })),
    [insights],
  )
  const insightFindingsByType = useMemo(
    () => ({
      improvements: (insights?.key_findings?.improvements ?? []).slice(0, 5),
      concerns: (insights?.key_findings?.concerns ?? []).slice(0, 5),
      overview: (insights?.key_findings?.overview ?? []).slice(0, 5),
    }),
    [insights],
  )
  const hasTrendingComparison =
    insights?.trending_crimes?.[0]?.previous !== null &&
    insights?.trending_crimes?.[0]?.previous !== undefined

  const insightsLoading = wantsInsights && (insights === undefined || multi === undefined)
  const crimeDashboardLoading =
    wantsCrimeDashboard && (crimeStats === undefined || crimeZipMap === undefined)
  const arrestDashboardLoading = wantsArrestDashboard && arrestStats === undefined
  const callsDashboardLoading = wantsCallsDashboard && callStats === undefined
  const crimesListLoading = wantsCrimesList && crimes === undefined
  const arrestsListLoading = wantsArrestsList && arrests === undefined
  const callsListLoading = wantsCallsList && calls === undefined

  const ingestProgressRows = useMemo(() => {
    return Object.entries(ingestSourceLabels).map(([source, label]) => {
      const run = runsBySource[source]
      if (!run) {
        return {
          label,
          status: 'idle',
          progress: 'No run yet',
          updatedAt: 'Never',
          progressPercent: 0,
          isIndeterminate: false,
        }
      }
      const totalTarget = run.total_target ?? 0
      const fetched = run.fetched_total ?? 0
      const inserted = run.inserted_total ?? 0
      const ratio = totalTarget > 0 ? Math.min(100, Math.round((fetched / totalTarget) * 100)) : null
      const isRunning = run.status === 'running'
      const progressPercent = ratio ?? (isRunning && fetched > 0 ? Math.min(95, Math.max(5, Math.round(Math.log10(fetched + 1) * 20))) : 0)
      const progress =
        ratio === null
          ? `${fetched.toLocaleString()} fetched · ${inserted.toLocaleString()} inserted`
          : `${ratio}% · ${fetched.toLocaleString()}/${totalTarget.toLocaleString()} fetched · ${inserted.toLocaleString()} inserted`
      return {
        label,
        status: run.status,
        progress,
        updatedAt: new Date(run.updated_at).toLocaleString(),
        progressPercent,
        isIndeterminate: ratio === null && isRunning,
      }
    })
  }, [runsBySource])

  const ingestProgressPanel = (
    <div className="rounded-xl border bg-card p-4 md:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold">Live Ingest Progress</h3>
        <Button
          type="button"
          variant="outline"
          className="h-8 px-3 text-xs"
          aria-expanded={isIngestPanelOpen}
          onClick={() => setIsIngestPanelOpen((open) => !open)}
        >
          {isIngestPanelOpen ? 'Collapse' : 'Expand'}
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Shared status for all dataset fetches and backfills. This panel is global so progress is visible from any app view.
      </p>
      {isIngestPanelOpen ? (
        <>
          <div className="mt-4 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {ingestProgressRows.map((row) => (
              <div key={row.label} className="rounded-md border bg-background p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{row.label}</span>
                  <span className="uppercase text-muted-foreground">{row.status}</span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={`h-full rounded-full bg-primary transition-all duration-500 ${
                      row.isIndeterminate ? 'w-2/5 animate-pulse' : ''
                    }`}
                    style={row.isIndeterminate ? undefined : { width: `${row.progressPercent}%` }}
                  />
                </div>
                <div className="mt-1 text-muted-foreground">{row.progress}</div>
                <div className="text-muted-foreground">Updated: {row.updatedAt}</div>
              </div>
            ))}
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <section className="rounded-md border bg-background p-3">
              <div className="mb-2 text-sm font-medium">Crimes Backfill Controls</div>
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 text-sm">
                  <span>Crimes year</span>
                  <input
                    className="h-9 w-32 rounded-md border bg-background px-3 text-sm"
                    type="number"
                    min={2010}
                    max={2100}
                    value={crimeFetchYear}
                    onChange={(event) => setCrimeFetchYear(Number(event.target.value))}
                  />
                </label>
                <Button
                  type="button"
                  className="h-9"
                  onClick={() => void handleLaunchCrimeFetch()}
                  disabled={!canLaunchCrimeFetch || isCrimeFetchLaunching}
                >
                  {isCrimeFetchLaunching ? 'Starting...' : 'Start Crimes Year Fetch'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9"
                  onClick={() => void handleResumeCrimeFetch()}
                >
                  Resume Crimes
                </Button>
                <Button type="button" variant="outline" className="h-9" onClick={() => void handleStopCrimeFetch()}>
                  Stop Crimes
                </Button>
              </div>
              <div className="mt-2 text-xs text-muted-foreground">Backfill control: {crimeFetchStatusLabel}</div>
            </section>

            <section className="rounded-md border bg-background p-3">
              <div className="mb-2 text-sm font-medium">Quick Refresh Controls</div>
              <div className="flex flex-wrap gap-2">
                <label className="grid gap-1 text-sm">
                  <span>Calls range</span>
                  <select
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={callsFetchDays}
                    onChange={(event) => setCallsFetchDays(Number(event.target.value) as 30 | 60 | 90)}
                  >
                    <option value={30}>Last 30 days</option>
                    <option value={60}>Last 60 days</option>
                    <option value={90}>Last 90 days</option>
                  </select>
                </label>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 self-end"
                  onClick={() => void handleRefreshCalls()}
                  disabled={isCallsFetchLaunching}
                >
                  {isCallsFetchLaunching ? 'Fetching Calls...' : `Fetch Calls (${callsFetchDays}d)`}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 self-end"
                  onClick={() => void handleStopCallsRefresh()}
                  disabled={isCallsFetchStopping}
                >
                  {isCallsFetchStopping ? 'Stopping Calls...' : 'Stop Calls'}
                </Button>
                <label className="grid gap-1 text-sm">
                  <span>Arrests range</span>
                  <select
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={arrestsFetchDays}
                    onChange={(event) => setArrestsFetchDays(Number(event.target.value) as 30 | 60 | 90)}
                  >
                    <option value={30}>Last 30 days</option>
                    <option value={60}>Last 60 days</option>
                    <option value={90}>Last 90 days</option>
                  </select>
                </label>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 self-end"
                  onClick={() => void handleRefreshArrests()}
                  disabled={isArrestsFetchLaunching}
                >
                  {isArrestsFetchLaunching ? 'Fetching Arrests...' : `Fetch Arrests (${arrestsFetchDays}d)`}
                </Button>
              </div>
              <div className="mt-2 text-xs text-muted-foreground">
                Use these to populate dashboard and list data on first run.
              </div>
            </section>
          </div>
        </>
      ) : null}
    </div>
  )

  const handleStopRunFromTopBar = async (source: string) => {
    if (source === 'crimes_backfill') {
      await stopCrimeBackfill({})
      return
    }
    if (source === 'arrests_backfill') {
      await stopArrestsBackfill({})
      return
    }
  }

  const activeJobsBar =
    activeRuns.length > 0 ? (
      <div className="app-active-jobs sticky top-0 z-20 rounded-md p-3 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Active Jobs
          </span>
          {activeRuns.map((run) => {
            const totalTarget = run.total_target ?? 0
            const fetched = run.fetched_total ?? 0
            const inserted = run.inserted_total ?? 0
            const sourceLabel = ingestSourceLabels[run.source] ?? run.source
            const progress =
              totalTarget > 0
                ? `${Math.min(100, Math.round((fetched / totalTarget) * 100))}%`
                : `${fetched.toLocaleString()} fetched`
            const canStop = run.source === 'crimes_backfill' || run.source === 'arrests_backfill'
            return (
              <div key={run._id} className="flex items-center gap-2 rounded border px-2 py-1 text-xs">
                <span className="font-medium">{sourceLabel}</span>
                <span className="text-muted-foreground">{progress}</span>
                <span className="text-muted-foreground">
                  {inserted.toLocaleString()} inserted
                </span>
                {canStop ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleStopRunFromTopBar(run.source)}
                  >
                    Stop
                  </Button>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    ) : null

  return (
    <div className={`app-shell ${page === 'insights' ? 'app-shell--insights' : ''}`}>
      {activeJobsBar}
      <div className="app-header">
        <div className="app-brand-block">
          <p className="app-kicker">Alamo Tech Collective</p>
          <h1 className="app-title">San Antonio Public Safety Insights</h1>
          <p className="app-subtitle"></p>
        </div>
        <div className="app-stamp">Filed<br />{currentDateLabel}</div>
      </div>
      <div className="app-nav-row">
        {navItems.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant={page === item.id ? 'default' : 'outline'}
            className={`app-nav-button ${page === item.id ? 'is-active' : ''}`}
            onClick={() => setPage(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <div className="app-days-row">
        {[30, 60, 90].map((value) => (
          <Button
            key={value}
            type="button"
            variant={days === value ? 'default' : 'outline'}
            className={`app-days-button ${days === value ? 'is-active' : ''}`}
            onClick={() => setDays(value as 30 | 60 | 90)}
          >
            {value} days
          </Button>
        ))}
      </div>
      {/* Live ingest UI is omitted on Insights; panel + hooks stay in this file for other tabs / dev. */}
      {page !== 'insights' ? ingestProgressPanel : null}
      {page === 'insights' &&
        (insightsLoading ? (
          <div className="bulletin-loading-panel bulletin-loading-panel--tall">
            <BulletinSpinner label="Loading insights…" />
          </div>
        ) : (
          <div className="bulletin-grid">
          <section className="bulletin-card span-8 tilt-left">
            <div className="bulletin-kicker bulletin-kicker--memo">
              <span className="bulletin-memo-label">Refresh Memo</span>
              <span className="bulletin-memo-live">Live</span>
              <div className="bulletin-memo-note">
                {activeInsightPanel?.note ?? 'Waiting on current insights snapshot.'}
              </div>
            </div>
            {activeInsightPanel ? (
              <div
                className={`bulletin-metric-embed bulletin-postit bulletin-metric-embed--${activeInsightPanel.tone}`}
              >
                <div className="bulletin-postit-tape" aria-hidden="true" />
                <div className="bulletin-postit-row">
                  <span className="bulletin-label">{activeInsightPanel.label}</span>
                  <span className="bulletin-value">{activeInsightPanel.value}</span>
                  {activeInsightPanel.trendLabel ? (
                    <span
                      className={`bulletin-postit-trend ${
                        (activeInsightPanel.trend ?? 0) >= 0 ? 'bulletin-up' : 'bulletin-down'
                      }`}
                    >
                      {activeInsightPanel.trendLabel}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="bulletin-empty">Waiting on current insights snapshot.</div>
            )}
            <div className="bulletin-strip" role="tablist" aria-label="Hero metric focus">
              {insightMetricPanels.map((panel) => (
                <button
                  key={panel.id}
                  type="button"
                  className={`bulletin-chip ${activeInsightMetric === panel.id ? 'is-active' : ''}`}
                  role="tab"
                  aria-selected={activeInsightMetric === panel.id}
                  onClick={() => setActiveInsightMetric(panel.id)}
                >
                  {panel.label}
                </button>
              ))}
            </div>
          </section>

          <section className="bulletin-card ink span-4 tilt-right">
            <div className="bulletin-head">
              <div>
                <h2>Crime File</h2>
                <span>Trending types</span>
              </div>
            </div>
            {(insights?.trending_crimes?.length ?? 0) > 0 ? (
              <>
                <table className="bulletin-data-table">
                  <thead>
                    <tr>
                      <th>Type</th>
                      <th>{hasTrendingComparison ? 'Last 30' : 'Count'}</th>
                      {hasTrendingComparison ? <th>Previous 30</th> : null}
                      {hasTrendingComparison ? <th>Change</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {(insights?.trending_crimes ?? []).slice(0, 6).map((crime: TrendingCrimeRow) => (
                      <tr key={crime.type}>
                        <td>{crime.type}</td>
                        <td>
                          <strong>{formatStat(crime.recent, 0)}</strong>
                        </td>
                        {hasTrendingComparison ? (
                          <td>{typeof crime.previous === 'number' ? formatStat(crime.previous, 0) : '-'}</td>
                        ) : null}
                        {hasTrendingComparison ? (
                          <td
                            className={
                              typeof crime.change === 'number'
                                ? crime.change > 0
                                  ? 'bulletin-up'
                                  : crime.change < 0
                                    ? 'bulletin-down'
                                    : undefined
                                : undefined
                            }
                          >
                            {typeof crime.change === 'number'
                              ? `${crime.change > 0 ? '+' : crime.change < 0 ? '-' : ''}${formatStat(
                                  Math.abs(crime.change),
                                  1,
                                )}%`
                              : '-'}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!hasTrendingComparison ? (
                  <p className="bulletin-note bulletin-note--tight">
                    60+ days needed for percent trend comparisons.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="bulletin-note">No trending crime types for this dataset window.</p>
            )}
          </section>

          <section className="bulletin-card span-5 tilt-right">
            <div className="bulletin-head">
              <div>
                <h2>Period Sheet</h2>
                <span>30 / 60 / 90 day ledger</span>
              </div>
            </div>
            <table className="bulletin-table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>30d</th>
                  <th>60d</th>
                  <th>90d</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Incidents</td>
                  {insightPeriodRows.map((row) => (
                    <td key={`incidents-${row.period}`}>
                      <strong>{formatStat(row.incidents, 1)}</strong>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Crime rate</td>
                  {insightPeriodRows.map((row) => (
                    <td key={`crime-rate-${row.period}`}>
                      <strong>{formatStat(row.crimeRate, 1)}</strong>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Arrests</td>
                  {insightPeriodRows.map((row) => (
                    <td key={`arrests-${row.period}`}>
                      <strong>{formatStat(row.arrests, 1)}</strong>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td>Clearance</td>
                  {insightPeriodRows.map((row) => (
                    <td key={`clearance-${row.period}`}>
                      <strong>{formatPercent(row.clearance, 1)}</strong>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </section>

          <section className="bulletin-card red span-3 tilt-left">
            <div className="bulletin-head">
              <div>
                <h2>CSI Sheet</h2>
                <span>Severity file</span>
              </div>
            </div>
            <div className="bulletin-stat-stack">
              {insightPeriodRows.map((row) => (
                <div className="bulletin-stat" key={`csi-period-${row.period}`}>
                  <span>{row.period} day CSI</span>
                  <div className="bulletin-stat-value">
                    <strong>{formatStat(row.csi, 1)}</strong>
                    <em className={row.csiTrend >= 0 ? 'bulletin-up' : 'bulletin-down'}>
                      {row.period === 90 ? 'internal trend' : `vs ${row.period + 30}d`} {formatPercent(Math.abs(row.csiTrend), 1)}
                    </em>
                  </div>
                </div>
              ))}
              <div className="bulletin-stat">
                <span>Violent CSI</span>
                <strong>{formatStat(insights?.safety_components?.violent_csi ?? 0, 1)}</strong>
              </div>
              <div className="bulletin-stat">
                <span>Property CSI</span>
                <strong>{formatStat(insights?.safety_components?.property_csi ?? 0, 1)}</strong>
              </div>
            </div>
            <div className="bulletin-methodology">
              <h3>Methodology</h3>
              <p>Based on US federal sentencing guidance and weighted crime severity.</p>
              <p>CSI values are normalized per 100,000 population and annualized.</p>
            </div>
          </section>

          <section className="bulletin-card yellow span-4 tilt-soft">
            <div className="bulletin-head">
              <div>
                <h2>Findings Clip</h2>
                <span>Selected notes</span>
              </div>
            </div>
            <div className="bulletin-findings-grid">
              <div className="bulletin-findings-column">
                <h4>Improvements</h4>
                {(insightFindingsByType.improvements ?? []).length > 0 ? (
                  insightFindingsByType.improvements.map((finding: InsightFinding, index: number) => (
                    <div key={`improvement-${index}`} className="bulletin-finding bulletin-finding--improvement">
                      {finding.text}
                    </div>
                  ))
                ) : (
                  <div className="bulletin-finding">No positive shifts flagged in this window.</div>
                )}
              </div>
              <div className="bulletin-findings-column">
                <h4>Concerns</h4>
                {(insightFindingsByType.concerns ?? []).length > 0 ? (
                  insightFindingsByType.concerns.map((finding: InsightFinding, index: number) => (
                    <div key={`concern-${index}`} className="bulletin-finding bulletin-finding--dark">
                      {finding.text}
                    </div>
                  ))
                ) : (
                  <div className="bulletin-finding">No high-risk concerns exceeded thresholds.</div>
                )}
              </div>
              <div className="bulletin-findings-column">
                <h4>Overview</h4>
                {(insightFindingsByType.overview ?? []).length > 0 ? (
                  insightFindingsByType.overview.map((finding: InsightFinding, index: number) => (
                    <div key={`overview-${index}`} className="bulletin-finding bulletin-finding--overview">
                      {finding.text}
                    </div>
                  ))
                ) : (
                  <div className="bulletin-finding">Overview signals are still loading.</div>
                )}
              </div>
            </div>
          </section>

          <section className="bulletin-card span-7 bulletin-chart-card tilt-left">
            <div className="bulletin-head">
              <div>
                <h2>Trend Strip</h2>
                <span>Daily crimes and arrests</span>
              </div>
            </div>
            <ChartContainer
              className="bulletin-chart"
              config={{
                crimes: { label: 'Crimes', color: '#d72638' },
                arrests: { label: 'Arrests', color: '#111111' },
              }}
            >
              <AreaChart data={insightTrendChartData}>
                <CartesianGrid vertical={false} strokeDasharray="4 4" />
                <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={20} />
                <YAxis allowDecimals={false} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Area
                  type="monotone"
                  dataKey="crimes"
                  stroke="#d72638"
                  fill="#d72638"
                  fillOpacity={0.18}
                  strokeWidth={3}
                />
                <Area
                  type="monotone"
                  dataKey="arrests"
                  stroke="#111111"
                  fill="#111111"
                  fillOpacity={0.1}
                  strokeWidth={3}
                />
                <Line type="monotone" dataKey="crimesMa7" stroke="#9f1239" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="arrestsMa7" stroke="#6b7280" strokeWidth={2} dot={false} />
              </AreaChart>
            </ChartContainer>
          </section>

          <section className="bulletin-card span-5 bulletin-chart-card tilt-right">
            <div className="bulletin-head">
              <div>
                <h2>Area Pile</h2>
                <span>Service area stack</span>
              </div>
            </div>
            <ChartContainer
              className="bulletin-chart"
              config={{
                crimes: { label: 'Crimes', color: '#d72638' },
                arrests: { label: 'Arrests', color: '#ffd23f' },
                calls: { label: 'Calls', color: '#b8b1a7' },
              }}
            >
              <BarChart data={insightAreaChartData} layout="vertical">
                <CartesianGrid horizontal={false} strokeDasharray="4 4" />
                <XAxis type="number" allowDecimals={false} />
                <YAxis dataKey="area" type="category" width={92} tickLine={false} axisLine={false} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar dataKey="crimes" stackId="area" fill="#d72638" radius={4} />
                <Bar dataKey="arrests" stackId="area" fill="#ffd23f" radius={4} />
                <Bar dataKey="calls" stackId="area" fill="#b8b1a7" radius={4} />
              </BarChart>
            </ChartContainer>
          </section>

          <section className="bulletin-card span-5 bulletin-chart-card tilt-soft">
            <div className="bulletin-head">
              <div>
                <h2>Hourly Pulse</h2>
                <span>Call volume by hour of day</span>
              </div>
            </div>
            <ChartContainer
              className="bulletin-chart"
              config={{ calls: { label: 'Call Volume', color: '#8b5cf6' } }}
            >
              <BarChart data={insightHourlyChartData}>
                <CartesianGrid vertical={false} strokeDasharray="4 4" />
                <XAxis dataKey="hour" tickLine={false} axisLine={false} minTickGap={14} />
                <YAxis allowDecimals={false} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Bar dataKey="calls" fill="#8b5cf6" radius={2} />
              </BarChart>
            </ChartContainer>
          </section>

          <section className="bulletin-card span-12 bulletin-chart-card gray tilt-soft">
            <div className="bulletin-head">
              <div>
                <h2>Zip Flags</h2>
                <span>High risk score rank</span>
              </div>
            </div>
            <div className="bulletin-bottom-grid">
              <ChartContainer
                className="bulletin-chart"
                config={{ score: { label: 'Risk Score', color: '#d72638' } }}
              >
                <BarChart data={insightZipChartData} layout="vertical">
                  <CartesianGrid horizontal={false} strokeDasharray="4 4" />
                  <XAxis type="number" allowDecimals={false} />
                  <YAxis dataKey="zip" type="category" width={84} tickLine={false} axisLine={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="score" fill="#d72638" radius={4}>
                    {insightZipChartData.map((entry: { zip: string; score: number }, index: number) => (
                      <Cell
                        key={`${entry.zip}-${index}`}
                        fill={['#d72638', '#ef4444', '#ff7b54', '#ffd23f', '#b8b1a7'][index] ?? '#d72638'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
              <DataTable
                headers={['Metric', 'Value']}
                rows={topKpi}
              />
            </div>
          </section>
        </div>
        ))}
      {page === 'crime-dashboard' &&
        (crimeDashboardLoading ? (
          <div className="bulletin-loading-panel bulletin-loading-panel--tall">
            <BulletinSpinner label="Loading crime dashboard…" />
          </div>
        ) : (
          <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Total Crimes</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {(crimeStats?.total_crimes ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">in the last {days} days</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Violent Crimes</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {(crimeStats?.violent_crimes ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">{violentCrimeRate.toFixed(1)}% of total</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Daily Average</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {Math.round((crimeStats?.total_crimes ?? 0) / days).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">crimes per day</p>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Top 10 Crime Types</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ crimes: { label: 'Number of Crimes', color: 'var(--color-chart-1)' } }}
              >
                <BarChart data={crimeTypeChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="type"
                    tickLine={false}
                    axisLine={false}
                    interval={0}
                    angle={-35}
                    textAnchor="end"
                    height={70}
                  />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="crimes" fill="var(--color-chart-1)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Crime Categories</h3>
              <ChartContainer className="h-[260px] w-full" config={{ crimes: { label: 'Crimes' } }}>
                <PieChart>
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Pie data={crimeCategoryChartData} dataKey="crimes" nameKey="category" cx="50%" cy="45%" outerRadius={88}>
                    {crimeCategoryChartData.map((entry, idx) => (
                      <Cell
                        key={`${entry.category}-${idx}`}
                        fill={severityPalette[idx % severityPalette.length]}
                      />
                    ))}
                  </Pie>
                  <ChartLegend content={<ChartLegendContent />} />
                </PieChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Crimes by Service Area</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ crimes: { label: 'Number of Crimes', color: 'var(--color-chart-2)' } }}
              >
                <BarChart data={crimeAreaChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="area" tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="crimes" fill="var(--color-chart-2)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Daily Crime Trend</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ crimes: { label: 'Daily Crime Count', color: 'var(--color-chart-3)' } }}
              >
                <AreaChart data={crimeTrendChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Area
                    type="monotone"
                    dataKey="crimes"
                    stroke="var(--color-chart-3)"
                    fill="var(--color-chart-3)"
                    fillOpacity={0.25}
                  />
                </AreaChart>
              </ChartContainer>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border bg-card p-4 md:col-span-2">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Crime Heatmap by Zip Code</h3>
                <span className="text-xs text-muted-foreground">
                  {crimeZipMap?.total_features ?? 0} zip areas
                </span>
              </div>
              <div className="h-[420px] overflow-hidden rounded-md border">
                <MapContainer
                  center={[29.4241, -98.4936]}
                  zoom={10}
                  minZoom={9}
                  maxZoom={11}
                  scrollWheelZoom={false}
                  className="h-full w-full"
                >
                  <TileLayer
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  />
                  <GeoJSON
                    key={crimeMapLayerKey}
                    data={crimeMapFeatureCollection}
                    style={(feature) => {
                      const count = Number(
                        (feature?.properties as { count?: number } | undefined)?.count ?? 0,
                      )
                      return {
                        fillColor: mapFillColor(
                          count,
                          crimeZipMap?.min_count ?? 0,
                          crimeZipMap?.max_count ?? 1,
                        ),
                        color: '#1f2937',
                        weight: 0.6,
                        fillOpacity: 0.65,
                      }
                    }}
                    onEachFeature={(feature, layer) => {
                      const zipCode = String(feature.properties?.ZCTA5CE10 ?? 'Unknown')
                      const count = Number(feature.properties?.count ?? 0)
                      const percentage = Number(feature.properties?.percentage ?? 0)
                      ;(layer as Layer).bindTooltip(
                        `<strong>Zip:</strong> ${zipCode}<br/><strong>Crimes:</strong> ${count.toLocaleString()}<br/><strong>Share:</strong> ${percentage.toFixed(1)}%`,
                      )
                    }}
                  />
                </MapContainer>
              </div>
              <div className="mt-3 rounded-md border bg-muted/20 p-2">
                <div className="text-xs font-medium text-muted-foreground">Crime Count by Zip Code</div>
                <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{(crimeZipMap?.min_count ?? 0).toLocaleString()}</span>
                  <div
                    className="h-2 flex-1 rounded-sm"
                    style={{
                      background:
                        'linear-gradient(90deg, rgb(34,197,94) 0%, rgb(253,224,71) 50%, rgb(239,68,68) 100%)',
                    }}
                  />
                  <span>{crimeMapMidpoint.toLocaleString()}</span>
                  <span>{(crimeZipMap?.max_count ?? 0).toLocaleString()}</span>
                </div>
              </div>
            </div>
            <DataTable
              headers={['Crime Type', 'Count', 'Percentage']}
              rows={(crimeStats?.crimes_by_type ?? []).map(([type, count]) => [
                type,
                count,
                `${(((count as number) / Math.max(crimeStats?.total_crimes ?? 1, 1)) * 100).toFixed(1)}%`,
              ])}
            />
            <DataTable
              headers={['Zip Code', 'Crime Count', 'Percentage']}
              rows={(crimeZipMap?.top_zip_codes ?? []).map((row) => [
                row.zip_code,
                row.count,
                `${row.percentage.toFixed(1)}%`,
              ])}
            />
          </div>
        </div>
        ))}
      {page === 'arrests-dashboard' &&
        (arrestDashboardLoading ? (
          <div className="bulletin-loading-panel bulletin-loading-panel--tall">
            <BulletinSpinner label="Loading arrests dashboard…" />
          </div>
        ) : (
          <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Total Arrests</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {(arrestStats?.total_arrests ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">in the last {days} days</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Felony Arrests</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {(arrestStats?.felony_arrests ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">{felonyRate.toFixed(1)}% of total</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Daily Average</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {Math.round((arrestStats?.total_arrests ?? 0) / days).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">arrests per day</p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Top 10 Offense Types</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ arrests: { label: 'Arrests', color: 'var(--color-chart-1)' } }}
              >
                <BarChart width={520} height={260} data={offenseChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="offense" tickLine={false} axisLine={false} interval={0} angle={-35} textAnchor="end" height={70} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="arrests" fill="var(--color-chart-1)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Arrests by Severity</h3>
              <ChartContainer
                className="h-[300px] w-full"
                config={{ arrests: { label: 'Arrests' } }}
              >
                <PieChart width={520} height={300}>
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Pie data={severityChartData} dataKey="arrests" nameKey="severity" cx="50%" cy="45%" outerRadius={88}>
                    {severityChartData.map((entry, idx) => (
                      <Cell
                        key={`${entry.severity}-${idx}`}
                        fill={severityPalette[idx % severityPalette.length]}
                      />
                    ))}
                  </Pie>
                  <ChartLegend content={<ChartLegendContent />} />
                </PieChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Arrests by Service Area</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ arrests: { label: 'Arrests', color: 'var(--color-chart-2)' } }}
              >
                <BarChart width={520} height={260} data={areaChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="area" tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="arrests" fill="var(--color-chart-2)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Daily Arrest Trend</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ arrests: { label: 'Daily Arrest Count', color: 'var(--color-chart-3)' } }}
              >
                <AreaChart width={520} height={260} data={trendChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Area
                    type="monotone"
                    dataKey="arrests"
                    stroke="var(--color-chart-3)"
                    fill="var(--color-chart-3)"
                    fillOpacity={0.25}
                  />
                </AreaChart>
              </ChartContainer>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <DataTable
              headers={['Offense', 'Count', 'Percentage']}
              rows={(arrestStats?.arrests_by_offense ?? []).map(([offense, count]) => [
                offense,
                count,
                `${(((count as number) / Math.max(arrestStats?.total_arrests ?? 1, 1)) * 100).toFixed(1)}%`,
              ])}
            />
            <DataTable
              headers={['Zip Code', 'Arrest Count']}
              rows={(arrestStats?.top_zip_codes ?? []).map(([zip, count]) => [zip, count])}
            />
          </div>
        </div>
        ))}
      {page === 'calls-dashboard' &&
        (callsDashboardLoading ? (
          <div className="bulletin-loading-panel bulletin-loading-panel--tall">
            <BulletinSpinner label="Loading calls dashboard…" />
          </div>
        ) : (
          <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-4">
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Total Calls</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {(callStats?.total_calls ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">in the last {days} days</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Emergency Calls</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {(callStats?.emergency_calls ?? 0).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">{emergencyCallRate.toFixed(1)}% of total</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Daily Average</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {Math.round((callStats?.total_calls ?? 0) / days).toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">calls per day</p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium text-muted-foreground">Avg Response Time</p>
              <p className="mt-2 text-3xl font-semibold tabular-nums">
                {callStats?.avg_response_minutes?.toFixed(1) ?? '-'}
              </p>
              <p className="text-xs text-muted-foreground">minutes</p>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Top 10 Problem Types</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ calls: { label: 'Calls', color: 'var(--color-chart-1)' } }}
              >
                <BarChart data={problemChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="problem"
                    tickLine={false}
                    axisLine={false}
                    interval={0}
                    angle={-35}
                    textAnchor="end"
                    height={70}
                  />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="calls" fill="var(--color-chart-1)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Calls by Priority</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ calls: { label: 'Calls', color: 'var(--color-chart-2)' } }}
              >
                <BarChart data={priorityChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="priority" tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="calls" fill="var(--color-chart-2)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Emergency vs Non-Emergency</h3>
              <ChartContainer className="h-[260px] w-full" config={{ calls: { label: 'Calls' } }}>
                <PieChart>
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Pie data={callTypeChartData} dataKey="calls" nameKey="type" cx="50%" cy="45%" outerRadius={88}>
                    {callTypeChartData.map((entry, idx) => (
                      <Cell key={`${entry.type}-${idx}`} fill={severityPalette[idx % severityPalette.length]} />
                    ))}
                  </Pie>
                  <ChartLegend content={<ChartLegendContent />} />
                </PieChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Calls by Service Area</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ calls: { label: 'Calls', color: 'var(--color-chart-3)' } }}
              >
                <BarChart data={callAreaChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="area" tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="calls" fill="var(--color-chart-3)" radius={4} />
                </BarChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Daily Call Volume Trend</h3>
              <ChartContainer
                className="h-[260px] w-full"
                config={{ calls: { label: 'Daily Calls', color: 'var(--color-chart-4)' } }}
              >
                <AreaChart data={callTrendChartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Area
                    type="monotone"
                    dataKey="calls"
                    stroke="var(--color-chart-4)"
                    fill="var(--color-chart-4)"
                    fillOpacity={0.25}
                  />
                </AreaChart>
              </ChartContainer>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <h3 className="mb-3 text-sm font-semibold">Top Disposition Types</h3>
              <ChartContainer className="h-[260px] w-full" config={{ calls: { label: 'Calls' } }}>
                <PieChart>
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Pie
                    data={callDispositionChartData}
                    dataKey="calls"
                    nameKey="disposition"
                    cx="50%"
                    cy="45%"
                    outerRadius={88}
                  >
                    {callDispositionChartData.map((entry, idx) => (
                      <Cell
                        key={`${entry.disposition}-${idx}`}
                        fill={severityPalette[idx % severityPalette.length]}
                      />
                    ))}
                  </Pie>
                  <ChartLegend content={<ChartLegendContent />} />
                </PieChart>
              </ChartContainer>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <DataTable
              headers={['Problem Type', 'Count', 'Percentage']}
              rows={(callStats?.calls_by_problem ?? []).map(([problem, count]) => [
                problem,
                count,
                `${(((count as number) / Math.max(callStats?.total_calls ?? 1, 1)) * 100).toFixed(1)}%`,
              ])}
            />
            <DataTable
              headers={['Zip Code', 'Call Count']}
              rows={(callStats?.top_zip_codes ?? []).map(([zip, count]) => [zip, count])}
            />
          </div>
        </div>
        ))}
      {page === 'crimes' && (
        <div className="space-y-4">
          <div className="rounded-xl border bg-card p-4">
            <h3 className="mb-3 text-base font-semibold">Filters</h3>
            <div className="grid gap-3 md:grid-cols-4">
              <label className="grid gap-1 text-sm">
                <span>Crime Type</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={crimeFilters.crime_type}
                  onChange={(e) => handleCrimeFilterChange('crime_type', e.target.value)}
                >
                  <option value="">All Crime Types</option>
                  {(crimeFilterOptions?.crime_types ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Against</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={crimeFilters.crime_against}
                  onChange={(e) => handleCrimeFilterChange('crime_against', e.target.value)}
                >
                  <option value="">All Categories</option>
                  {(crimeFilterOptions?.crime_against ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Service Area</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={crimeFilters.service_area}
                  onChange={(e) => handleCrimeFilterChange('service_area', e.target.value)}
                >
                  <option value="">All Areas</option>
                  {(crimeFilterOptions?.service_areas ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Zip Code</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={crimeFilters.zip_code}
                  onChange={(e) => handleCrimeFilterChange('zip_code', e.target.value)}
                >
                  <option value="">All Zip Codes</option>
                  {(crimeFilterOptions?.zip_codes ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Date From</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="date"
                  value={crimeFilters.date_from}
                  onChange={(e) => handleCrimeFilterChange('date_from', e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span>Date To</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="date"
                  value={crimeFilters.date_to}
                  onChange={(e) => handleCrimeFilterChange('date_to', e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm md:col-span-2">
                <span>Search</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="text"
                  placeholder="Search crimes..."
                  value={crimeFilters.search}
                  onChange={(e) => handleCrimeFilterChange('search', e.target.value)}
                />
              </label>
            </div>
            <div className="mt-3 flex gap-2">
              <Button type="button" variant="outline" onClick={() => setCrimeFilters(initialCrimeFilters)}>
                Clear Filters
              </Button>
            </div>
          </div>

          {crimesListLoading ? (
            <div className="bulletin-loading-panel bulletin-loading-panel--list">
              <BulletinSpinner label="Loading crime records…" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-sm">
                <h3 className="font-semibold">Crime Records</h3>
                <span className="text-muted-foreground">
                  {(crimes?.total ?? 0).toLocaleString()} total records
                </span>
              </div>
              <DataTable
                headers={['Report ID', 'Date', 'Type', 'Against', 'Area', 'Zip']}
                rows={(crimes?.rows ?? []).map((row) => [
                  row.report_id,
                  row.report_date,
                  row.crime_type,
                  row.crime_against,
                  row.service_area,
                  row.zip_code,
                ])}
              />
            </>
          )}
        </div>
      )}
      {page === 'arrests' && (
        <div className="space-y-4">
          <div className="rounded-xl border bg-card p-4">
            <h3 className="mb-3 text-base font-semibold">Filters</h3>
            <div className="grid gap-3 md:grid-cols-4">
              <label className="grid gap-1 text-sm">
                <span>Offense Type</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={arrestFilters.offense}
                  onChange={(e) => handleArrestFilterChange('offense', e.target.value)}
                >
                  <option value="">All Offenses</option>
                  {(arrestFilterOptions?.offenses ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Severity</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={arrestFilters.severity}
                  onChange={(e) => handleArrestFilterChange('severity', e.target.value)}
                >
                  <option value="">All Severities</option>
                  {(arrestFilterOptions?.severities ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Service Area</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={arrestFilters.service_area}
                  onChange={(e) => handleArrestFilterChange('service_area', e.target.value)}
                >
                  <option value="">All Areas</option>
                  {(arrestFilterOptions?.service_areas ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Zip Code</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={arrestFilters.zip_code}
                  onChange={(e) => handleArrestFilterChange('zip_code', e.target.value)}
                >
                  <option value="">All Zip Codes</option>
                  {(arrestFilterOptions?.zip_codes ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Date From</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="date"
                  value={arrestFilters.date_from}
                  onChange={(e) => handleArrestFilterChange('date_from', e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span>Date To</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="date"
                  value={arrestFilters.date_to}
                  onChange={(e) => handleArrestFilterChange('date_to', e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm md:col-span-2">
                <span>Search</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="text"
                  placeholder="Search offenses..."
                  value={arrestFilters.search}
                  onChange={(e) => handleArrestFilterChange('search', e.target.value)}
                />
              </label>
            </div>
            <div className="mt-3 flex gap-2">
              <Button type="button" variant="outline" onClick={() => setArrestFilters(initialArrestFilters)}>
                Clear Filters
              </Button>
            </div>
          </div>

          {arrestsListLoading ? (
            <div className="bulletin-loading-panel bulletin-loading-panel--list">
              <BulletinSpinner label="Loading arrest records…" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-sm">
                <h3 className="font-semibold">Arrest Records</h3>
                <span className="text-muted-foreground">{arrestCountLabel}</span>
              </div>
              <DataTable
                headers={['Report ID', 'Date', 'Person ID', 'Offense', 'Severity', 'Area', 'Zip', 'Month']}
                rows={(arrests?.rows ?? []).map((row) => [
                  row.report_id,
                  row.report_date,
                  row.person_id,
                  row.offense,
                  row.severity,
                  row.service_area,
                  row.zip_code ?? '',
                  row.report_month ?? '',
                ])}
              />
            </>
          )}
        </div>
      )}
      {page === 'calls' && (
        <div className="space-y-4">
          <div className="rounded-xl border bg-card p-4">
            <h3 className="mb-3 text-base font-semibold">Filters</h3>
            <div className="grid gap-3 md:grid-cols-4">
              <label className="grid gap-1 text-sm">
                <span>Problem Type</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={callsFilters.problem}
                  onChange={(e) => handleCallsFilterChange('problem', e.target.value)}
                >
                  <option value="">All Problems</option>
                  {(callsFilterOptions?.problems ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Priority</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={callsFilters.priority}
                  onChange={(e) => handleCallsFilterChange('priority', e.target.value)}
                >
                  <option value="">All Priorities</option>
                  {(callsFilterOptions?.priorities ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value.startsWith('Priority') ? value : `Priority ${value}`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Call Type</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={callsFilters.call_type}
                  onChange={(e) => handleCallsFilterChange('call_type', e.target.value)}
                >
                  <option value="">All Types</option>
                  {(callsFilterOptions?.call_types ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Service Area</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={callsFilters.service_area}
                  onChange={(e) => handleCallsFilterChange('service_area', e.target.value)}
                >
                  <option value="">All Areas</option>
                  {(callsFilterOptions?.service_areas ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Zip Code</span>
                <select
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={callsFilters.postal_code}
                  onChange={(e) => handleCallsFilterChange('postal_code', e.target.value)}
                >
                  <option value="">All Zip Codes</option>
                  {(callsFilterOptions?.postal_codes ?? []).map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span>Date From</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="date"
                  value={callsFilters.date_from}
                  onChange={(e) => handleCallsFilterChange('date_from', e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span>Date To</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="date"
                  value={callsFilters.date_to}
                  onChange={(e) => handleCallsFilterChange('date_to', e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm md:col-span-2">
                <span>Search</span>
                <input
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  type="text"
                  placeholder="Search calls..."
                  value={callsFilters.search}
                  onChange={(e) => handleCallsFilterChange('search', e.target.value)}
                />
              </label>
            </div>
            <div className="mt-3 flex gap-2">
              <Button type="button" variant="outline" onClick={() => setCallsFilters(initialCallsFilters)}>
                Clear Filters
              </Button>
            </div>
          </div>

          {callsListLoading ? (
            <div className="bulletin-loading-panel bulletin-loading-panel--list">
              <BulletinSpinner label="Loading call records…" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-sm">
                <h3 className="font-semibold">Call Records</h3>
                <span className="text-muted-foreground">
                  {(calls?.total ?? 0).toLocaleString()} total records
                </span>
              </div>
              <DataTable
                headers={[
                  'Incident #',
                  'Date/Time',
                  'Priority',
                  'Problem',
                  'Type',
                  'Service Area',
                  'Zip',
                  'Disposition',
                  'Response Time',
                ]}
                rows={(calls?.rows ?? []).map((row) => [
                  row.incident_number,
                  row.response_date,
                  row.priority,
                  row.problem,
                  row.call_type,
                  row.service_area,
                  row.postal_code ?? '',
                  row.disposition_type ?? '-',
                  row.response_seconds ? `${(row.response_seconds / 60).toFixed(1)} min` : '-',
                ])}
              />
            </>
          )}
        </div>
      )}
      <div className="app-footer">
        <span className="font-mono">
          Convex:{' '}
          {ping === undefined ? 'loading…' : ping ? JSON.stringify(ping) : 'unavailable'}
        </span>
        {showPagination ? (
          <div className="app-pagination">
            <Button
              type="button"
              variant="outline"
              className="app-nav-button"
              disabled={listPage <= 1}
              onClick={() => setListPage((p) => Math.max(1, p - 1))}
            >
              Prev
            </Button>
            <div className="flex items-center gap-1">
              {paginationItems.map((item, index) =>
                item === 'ellipsis' ? (
                  <span key={`ellipsis-${index}`} className="px-2 text-muted-foreground">
                    ...
                  </span>
                ) : (
                  <Button
                    key={item}
                    type="button"
                    variant={listPage === item ? 'default' : 'outline'}
                    className={`app-nav-button ${listPage === item ? 'is-active' : ''}`}
                    onClick={() => setListPage(item)}
                  >
                    {item}
                  </Button>
                ),
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              className="app-nav-button"
              disabled={!canGoNext}
              onClick={() => setListPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default function App() {
  if (!import.meta.env.VITE_CONVEX_URL) {
    return <SetupConvex />
  }
  return <ConnectedHome />
}
