# Charts and custom components

## Charts

`ChartContainer` provides Recharts parts: BarChart, LineChart, AreaChart,
PieChart, RadarChart, RadialBarChart, ScatterChart, ComposedChart, their series,
axes, `ChartTooltip` and `ChartLegend`. Supply `aria-label` and a `description`
stating the data in words for contexts where the chart cannot load.

```mdx
<ChartContainer config={{ visitors: { label: "Visitors", color: "var(--chart-1)" } }} aria-label="Monthly visitors" description="Visitors rose from 120 in January to 180 in March.">
  <BarChart accessibilityLayer data={[{ month: "Jan", visitors: 120 }, { month: "Mar", visitors: 180 }]}>
    <XAxis dataKey="month" />
    <YAxis />
    <ChartTooltip content={<ChartTooltipContent />} />
    <Bar dataKey="visitors" fill="var(--color-visitors)" isAnimationActive={false} />
  </BarChart>
</ChartContainer>
```

## Custom components

Create an `.mdx` module, such as `components/status.mdx`:

```mdx
export function Status({ label }) {
  return <span style={{ padding: '2px 8px', border: '1px solid currentColor' }}>{label}</span>
}

export const componentMeta = {
  Status: {
    description: 'A small status label',
    props: { label: { type: 'string', default: 'Draft' } },
  },
}
```

Import named exports using project-root `workspace:` paths:

```mdx
import { Status } from 'workspace:components/status.mdx'

Current state: <Status label="In review" />
```

- Only `.mdx` modules; no leading slash in paths.
- Export names must not shadow built-in components.
- JavaScript/JSX only. Named React hooks and helpers are allowed; other
  packages, dynamic imports, re-exports and TypeScript are not.
- Components run in an isolated frame without network access. Custom code
  in shared projects requires the person's consent.
- `componentMeta` is literal data. Prop types: string, number, boolean;
  defaults must match their types.
- Before saving, pass the draft `source` to `preview_component`. Preview
  failures reach the model where the chat supports feedback.
