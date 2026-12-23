import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Text } from "react-native"
import { ThemeProvider } from "../../../apps/openboard/src/theme"
import {
  Button, EmptyState, ErrorState, Field, Input, Page, SegmentedControl, Select, SettingsSection,
  Skeleton, SkeletonBoard, SkeletonCard, SkeletonList, SkeletonText, Switch, Textarea,
} from "../../../apps/openboard/src/components/ui"

const noop = () => {}
const options = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }]

const cases: Record<string, () => ReactElement> = {
  page: () => <Page title="Agents" subtitle="Who is on duty" actions={<Button>Add</Button>}><Text>body</Text></Page>,
  pageBare: () => <Page scrollable={false} width="full"><Text>body</Text></Page>,
  switchOn: () => <Switch checked onChange={noop} label="Notifications" />,
  switchOff: () => <Switch checked={false} onChange={noop} disabled accessibilityLabel="Quiet" />,
  field: () => <Field label="Name" hint="Shown on cards" error="Required"><Input value="" onChangeText={noop} placeholder="Ada" /></Field>,
  fieldHint: () => <Field label="Name" hint="Shown on cards"><Input value="" onChangeText={noop} /></Field>,
  textarea: () => <Textarea value="x" onChangeText={noop} />,
  select: () => <Select value="b" options={options} onChange={noop} accessibilityLabel="Pick" />,
  segmented: () => <SegmentedControl value="a" options={options} onChange={noop} accessibilityLabel="Mode" />,
  segmentedField: () => <Field label="Mode" error="Pick one"><SegmentedControl value="a" options={options} onChange={noop} /></Field>,
  empty: () => <EmptyState title="Nothing needs you" body="All clear" action={<Button>Refresh</Button>} />,
  error: () => <ErrorState message="Failed to fetch" onRetry={noop} />,
  errorNoRetry: () => <ErrorState title="Offline" message="No route" />,
  skeleton: () => <Skeleton width={40} height={8} />,
  skeletonText: () => <SkeletonText lines={4} />,
  skeletonCard: () => <SkeletonCard />,
  skeletonList: () => <SkeletonList rows={3} />,
  skeletonBoard: () => <SkeletonBoard columns={2} />,
  section: () => <SettingsSection title="Appearance" description="Theme and density"><Text>rows</Text></SettingsSection>,
}

export const render = (name: string, scheme: "dark" | "light" = "dark") =>
  renderToStaticMarkup(<ThemeProvider preference={scheme}>{cases[name]!()}</ThemeProvider>)
