import * as React from 'react'
import * as RechartsPrimitive from 'recharts'
import { cn } from '@/lib/utils'

type ChartConfig = {
  [k: string]: {
    label?: string
    color?: string
  }
}

const ChartContext = React.createContext<{ config: ChartConfig } | null>(null)

function useChart() {
  const context = React.useContext(ChartContext)
  if (!context) throw new Error('useChart must be used within ChartContainer')
  return context
}

function ChartContainer({
  id,
  className,
  children,
  config,
}: React.ComponentProps<'div'> & {
  config: ChartConfig
  children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>['children']
}) {
  const chartId = React.useId().replace(/:/g, '')
  const containerId = `chart-${id ?? chartId}`
  return (
    <ChartContext.Provider value={{ config }}>
      <div
        data-chart={containerId}
        style={{ minWidth: 0, minHeight: 0 }}
        className={cn(
          '[&_.recharts-cartesian-grid_line[stroke="#ccc"]]:stroke-border/50 [&_.recharts-tooltip-cursor]:stroke-border [&_.recharts-polar-grid_[stroke="#ccc"]]:stroke-border [&_.recharts-sector[stroke="#fff"]]:stroke-transparent',
          className,
        )}
      >
        <RechartsPrimitive.ResponsiveContainer width="100%" height="100%">
          {children}
        </RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  )
}

const ChartTooltip = RechartsPrimitive.Tooltip

type ChartPayloadItem = {
  dataKey?: string | number
  name?: string
  value?: string | number
  color?: string
}

function ChartTooltipContent({
  active,
  payload,
  className,
}: {
  active?: boolean
  payload?: ChartPayloadItem[]
  className?: string
}) {
  const { config } = useChart()
  if (!active || !payload?.length) return null
  return (
    <div className={cn('rounded-lg border bg-background px-3 py-2 text-xs shadow-sm', className)}>
      {payload.map((item, index) => {
        const key = String(item.dataKey ?? item.name ?? 'value')
        const label = config[key]?.label ?? item.name ?? key
        return (
          <div key={`${key}-${index}`} className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">{label}</span>
            <span className="font-medium tabular-nums">{item.value}</span>
          </div>
        )
      })}
    </div>
  )
}

const ChartLegend = RechartsPrimitive.Legend

function ChartLegendContent({
  payload,
}: {
  payload?: ChartPayloadItem[]
}) {
  const { config } = useChart()
  if (!payload?.length) return null
  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-3 text-xs">
      {payload.map((item, index) => {
        const key = String(item.dataKey ?? item.value)
        const label = config[key]?.label ?? item.value
        return (
          <span key={`${key}-${index}`} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color }} />
            {label}
          </span>
        )
      })}
    </div>
  )
}

export { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent }
