import { useEffect, useMemo, useRef, useState } from "react"
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { domClass } from "../web-attrs"
import type { BoardColumn, BoardEpicOption, BoardQuery } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
import { useShellMeta } from "../components/shell/shell-meta"
import { useInstances } from "../instances/context"
import { useTheme, useViewport } from "../theme"
import { BoardCardItem } from "./BoardCardItem"
import { actionErrorMessage } from "./card-model"
import { FilterPickerDialog } from "./FilterPickerDialog"
import { applySearchResync, boardHasNoCards, buildFilterChips, DONE_PERIODS, extractCardJump, SCOPES, selectedPhoneStage, stageLabel } from "./model"
import { useBoardData } from "./use-board-data"

type Picker = "epic" | "agent" | "type"

function selectedOf(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean)
}

function filterLabel(name: string, value: string): string {
  const count = selectedOf(value).length
  return count ? `${name} (${count})` : name
}

function epicOptions(epics: BoardEpicOption[], noEpic: number): { id: string; label: string; meta?: string }[] {
  return [
    ...epics.map((epic) => ({ id: epic.id, label: `${epic.id} ${epic.title}`, meta: epic.draft ? undefined : `${epic.done}/${epic.total}` })),
    { id: "none", label: "No epic", meta: `${noEpic}` },
  ]
}

function dropChip(query: Required<BoardQuery>, kind: string, value: string): Required<BoardQuery> {
  const cut = (current: string) => current.split(",").map((item) => item.trim()).filter((item) => item && item !== value).join(",")
  if (kind === "epic") return { ...query, epic: cut(query.epic) }
  if (kind === "agent") return { ...query, agent: cut(query.agent) }
  if (kind === "type") return { ...query, type: cut(query.type) }
  return { ...query, blocked: false }
}

export function BoardView({ query, onQuery, onSelect }: {
  query: Required<BoardQuery>
  onQuery: (next: Required<BoardQuery>) => void
  onSelect: (id: string) => void
}) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const { client } = useInstances()
  const { write } = useShellMeta()
  const { data, loading, error, refresh } = useBoardData(query)
  const [text, setText] = useState(query.q)
  const [off, setOff] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyCard, setBusyCard] = useState<string | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [doneOpen, setDoneOpen] = useState(false)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [hint, setHint] = useState(false)
  const busyRef = useRef<string | null>(null)
  const onQueryRef = useRef(onQuery)
  const onSelectRef = useRef(onSelect)
  const queryRef = useRef(query)
  const jumpedQ = useRef<string | null>(null)
  const textRef = useRef(text)
  const searchBase = useRef(query.q)
  textRef.current = text
  onQueryRef.current = onQuery
  onSelectRef.current = onSelect
  queryRef.current = query

  useEffect(() => {
    const next = applySearchResync(textRef.current, searchBase.current, query.q)
    searchBase.current = next.baseline
    if (next.text !== textRef.current) setText(next.text)
  }, [query.q])

  useEffect(() => {
    const handle = setTimeout(() => {
      const trimmed = text.trim()
      const current = queryRef.current
      if (trimmed === current.q) return
      onQueryRef.current({ ...current, q: trimmed })
    }, 250)
    return () => clearTimeout(handle)
  }, [text])

  const columns = useMemo(() => {
    if (!data) return [] as BoardColumn[]
    return off ? [...data.columns, ...data.offscreen.columns] : data.columns
  }, [data, off])

  const stage = selectedPhoneStage(columns, picked)
  const columnsRef = useRef(columns)
  const phoneRef = useRef(isPhone)
  const stageRef = useRef(stage)
  columnsRef.current = columns
  phoneRef.current = isPhone
  stageRef.current = stage
  useEffect(() => {
    if (Platform.OS !== "web") return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("input, textarea, [contenteditable='true']")) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (document.querySelector('[role="dialog"]') || target?.closest('[role="dialog"]')) return
      const stages = columnsRef.current.map((column) => column.stage)
      if (phoneRef.current && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault()
        const index = Math.max(0, stages.indexOf(stageRef.current))
        const next = stages[index + (event.key === "ArrowRight" ? 1 : -1)]
        if (!next) return
        const first = columnsRef.current.find((column) => column.stage === next)?.cards[0]?.id ?? null
        setPicked(next)
        setCurrentId(first)
        return
      }
      if (window.matchMedia("(pointer: coarse)").matches && window.innerWidth <= 599) return
      const rows = () => {
        const phone = window.innerWidth <= 599
        const cols = phone ? columnsRef.current.filter((column) => column.stage === stageRef.current) : columnsRef.current
        return cols.flatMap((column) => column.cards)
      }
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault()
        const list = rows()
        setCurrentId((prev) => list[Math.min(list.length - 1, Math.max(0, list.findIndex((card) => card.id === prev) + 1))]?.id ?? prev)
        try {
          if (!sessionStorage.getItem("openboard-list-hint")) {
            sessionStorage.setItem("openboard-list-hint", "1")
            setHint(true)
          }
        } catch { /* private */ }
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault()
        const list = rows()
        setCurrentId((prev) => {
          const index = list.findIndex((card) => card.id === prev)
          return list[Math.max(0, index < 0 ? 0 : index - 1)]?.id ?? prev
        })
      } else if (event.key === "Enter") {
        setCurrentId((prev) => { if (prev) onSelectRef.current(prev); return prev })
      } else if (event.key === "Escape") {
        setCurrentId(null)
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])
  useEffect(() => {
    if (Platform.OS !== "web" || !currentId) return
    const node = document.querySelector(".bcard[aria-current='true'] a.st") as HTMLElement | null
    node?.focus()
  }, [currentId, stage])

  useEffect(() => {
    if (!data) return
    const jump = extractCardJump(query.q)
    if (!jump || jumpedQ.current === query.q) return
    const cards = [...data.columns, ...data.offscreen.columns].flatMap((column) => column.cards)
    const card = cards.find((item) => item.id.toLowerCase() === jump.toLowerCase())
    if (!card) return
    jumpedQ.current = query.q
    onSelectRef.current(card.id)
  }, [data, query.q])

  const titles = useMemo(() => new Map((data?.options?.epics ?? []).map((epic) => [epic.id, epic.title])), [data])
  const chips = buildFilterChips(query, titles)
  const active = columns.find((column) => column.stage === stage) ?? columns[0]
  const boardEmpty = data !== null && boardHasNoCards(data.columns, data.offscreen)
  const ink = { color: theme.colors.ink, fontFamily: theme.fonts.sans }
  const meta = { color: theme.colors.ink2, fontSize: theme.typography.meta.fontSize, lineHeight: theme.typography.meta.lineHeight }

  const doneLabel = (period: typeof query.done) => period === "24h" ? "Last 24 hours" : period === "30d" ? "Last 30 days" : period === "all" ? "All time" : "Last 7 days"

  const act = async (cardId: string, payload: Record<string, unknown>) => {
    if (!write || busyRef.current) return
    busyRef.current = cardId
    setBusyCard(cardId)
    setActionError(null)
    try {
      const result = await client.postAction(payload)
      const failed = actionErrorMessage(result)
      if (failed) setActionError(failed)
      else refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Action failed")
    } finally {
      busyRef.current = null
      setBusyCard(null)
    }
  }

  const options = data?.options
  const pickerOptions = !options || !picker
    ? []
    : picker === "epic"
      ? epicOptions(options.epics, options.noEpic)
      : (picker === "agent" ? options.agents : options.types).map((id) => ({ id, label: id }))
  const pickerSelected = picker === "epic" ? selectedOf(query.epic) : picker === "agent" ? selectedOf(query.agent) : picker === "type" ? selectedOf(query.type) : []
  const applyPicker = (next: string[]) => {
    const value = next.join(",")
    if (picker === "epic") onQuery({ ...query, epic: value })
    else if (picker === "agent") onQuery({ ...query, agent: value })
    else if (picker === "type") onQuery({ ...query, type: value })
  }

  const shown = columns.reduce((sum, column) => sum + column.cards.length, 0)
  const filtered = Boolean(query.q || query.epic || query.agent || query.type || query.blocked)
  const countLabel = filtered ? `${shown} of ${data?.total ?? shown} cards` : `${data?.total ?? shown} cards`
  return (
    <View {...{ dataSet: { board: "1" } }} style={{ flex: 1, gap: theme.space[3] }}>
      <Text {...{ dataSet: { boardCount: "1" } }} style={meta}>{countLabel}</Text>
      {hint ? <Text ref={domClass("list-hint")} style={meta}>j k move · Enter open · ? all shortcuts</Text> : null}
      <TextInput
        value={text}
        onChangeText={setText}
        accessibilityLabel="Filter by title, ID or tag"
        placeholder="Filter by title, ID or tag"
        placeholderTextColor={theme.colors.ink3}
        onSubmitEditing={() => {
          const trimmed = text.trim()
          setText(trimmed)
          const jump = extractCardJump(trimmed)
          if (jump) onSelect(jump)
          onQuery({ ...query, q: trimmed })
        }}
        style={{
          height: isPhone ? theme.layout.controlHTouch : theme.layout.controlH,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.control,
          paddingHorizontal: theme.space[3],
          color: theme.colors.ink,
          backgroundColor: theme.colors.surface1,
          fontFamily: theme.fonts.sans,
          fontSize: theme.typography.body.fontSize,
        }}
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space[2], alignItems: "center" }} {...(isPhone ? { dataSet: { filterSheet: "1" } } : {})}>
        <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: theme.space[2], alignItems: "center" }}>
        {SCOPES.map(([id, label]) => {
          const on = query.scope === id
          const count = data?.counts[id] ?? (id === "all" ? data?.total ?? 0 : 0)
          return (
            <Pressable key={id} accessibilityRole="radio" {...{ dataSet: { scope: id } }} accessibilityState={{ selected: on, checked: on }} aria-checked={on} onPress={() => onQuery({ ...query, scope: id })}>
              <Pill tone={on ? "accent" : "neutral"}>{`${label} ${count}`}</Pill>
            </Pressable>
          )
        })}
        </View>
        {options ? (
          <Pressable accessibilityRole="button" onPress={() => setPicker("epic")}>
            <Pill tone={query.epic ? "accent" : "neutral"}>{filterLabel("Epic", query.epic)}</Pill>
          </Pressable>
        ) : null}
        {options && options.agents.length ? (
          <Pressable accessibilityRole="button" onPress={() => setPicker("agent")}>
            <Pill tone={query.agent ? "accent" : "neutral"}>{filterLabel("Agent", query.agent)}</Pill>
          </Pressable>
        ) : null}
        {options && options.types.length ? (
          <Pressable accessibilityRole="button" onPress={() => setPicker("type")}>
            <Pill tone={query.type ? "accent" : "neutral"}>{filterLabel("Type", query.type)}</Pill>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: query.blocked }} aria-checked={query.blocked} onPress={() => onQuery({ ...query, blocked: !query.blocked })}>
          <Pill tone={query.blocked ? "warn" : "neutral"}>Blocked only</Pill>
        </Pressable>
        <View style={{ position: "relative" }}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Done ${query.done} column menu`} {...{ dataSet: { colMenu: "1" } }} onPress={() => setDoneOpen((value) => !value)}>
            <Pill tone="neutral">{`Done ${query.done}`}</Pill>
          </Pressable>
          {doneOpen ? (
            <View {...{ dataSet: { doneMenu: "1" } }} style={{ position: "absolute", top: "100%", left: 0, zIndex: 20, minWidth: 200, marginTop: 4, padding: theme.space[2], borderRadius: theme.radius.control, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border, gap: theme.space[1] }}>
              <Text style={{ ...meta, fontWeight: "700" }}>Done cards shown for</Text>
              {DONE_PERIODS.map((period) => (
                <Pressable
                  key={period}
                  accessibilityRole="menuitemradio"
                  accessibilityState={{ checked: query.done === period }}
                  {...{ dataSet: { donePeriod: period } }}
                  onPress={() => { onQuery({ ...query, done: period }); setDoneOpen(false) }}
                >
                  <Text style={{ ...ink, fontWeight: query.done === period ? "700" : "500" }}>{doneLabel(period)}{data?.done?.counts?.[period] != null ? ` ${data.done.counts[period]}` : ""}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
        <Text {...{ dataSet: { doneLine: "1" } }} style={meta}>{query.done === "7d" ? "Last 7 days" : query.done === "all" ? "All time" : doneLabel(query.done)}</Text>
        {data && data.offscreen.failed + data.offscreen.cancelled > 0 ? (
          <Pressable accessibilityRole="switch" accessibilityState={{ checked: off }} aria-checked={off} onPress={() => setOff((value) => !value)}>
            <Pill tone={off ? "danger" : "neutral"}>{`Off-screen ${data.offscreen.failed + data.offscreen.cancelled}`}</Pill>
          </Pressable>
        ) : null}
      </ScrollView>
      {chips.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space[2] }}>
          {chips.map((chip) => (
            <Pressable key={chip.key} accessibilityRole="button" accessibilityLabel={`Clear ${chip.label}`} onPress={() => onQuery(dropChip(query, chip.kind, chip.value))}>
              <Pill>{`${chip.label} ×`}</Pill>
            </Pressable>
          ))}
        </View>
      ) : null}
      {actionError ? (
        <Card tone="danger">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{actionError}</Text>
            <Button variant="secondary" size="sm" onPress={() => setActionError(null)}>Dismiss</Button>
          </View>
        </Card>
      ) : null}
      {loading && !data ? <Text style={{ ...ink, fontSize: theme.typography.body.fontSize }}>Loading board…</Text> : null}
      {error ? (
        <Card tone="danger" padding="compact">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ color: theme.colors.danger, fontFamily: theme.fonts.sans }}>{error}</Text>
            <Button variant="secondary" onPress={refresh}>Retry</Button>
          </View>
        </Card>
      ) : null}
      {!loading && boardEmpty ? (
        <Text style={meta}>No cards match these filters.</Text>
      ) : null}
      {data && !isPhone && !boardEmpty ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[3], alignItems: "stretch" }}>
          {columns.map((column) => (
            <View key={column.stage} ref={domClass("bcol")} {...{ dataSet: { stage: column.stage } }} style={{ width: 290, flexShrink: 0, flex: 1, height: "100%", gap: theme.space[2] }}>
              <Text style={{ ...ink, fontWeight: "700" }}>{`${stageLabel(column.stage)} ${column.cards.length}`}</Text>
              <ScrollView nestedScrollEnabled style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2], paddingBottom: theme.space[3] }}>
                {column.cards.length ? column.cards.map((card) => (
                  <BoardCardItem key={card.id} card={card} current={currentId === card.id} busy={busyCard === card.id} write={write} onSelect={onSelect} onAct={(payload) => act(card.id, payload)} />
                )) : <Text style={meta}>Nothing here</Text>}
              </ScrollView>
            </View>
          ))}
        </ScrollView>
      ) : null}
      {data && isPhone && active && !boardEmpty ? (
        <View style={{ gap: theme.space[2], flex: 1, height: "100%" }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space[2] }} {...{ dataSet: { colSwitch: "1" } }}>
            <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: theme.space[2] }}>
            {columns.map((column) => (
              <Pressable key={column.stage} accessibilityRole="tab" {...{ dataSet: { col: column.stage } }} accessibilityLabel={`${stageLabel(column.stage)} (${column.cards.length})`} accessibilityState={{ selected: column.stage === active.stage }} aria-selected={column.stage === active.stage} onPress={() => setPicked(column.stage)}>
                <Pill tone={column.stage === active.stage ? "accent" : "neutral"}>{`${stageLabel(column.stage)} (${column.cards.length})`}</Pill>
              </Pressable>
            ))}
            </View>
          </ScrollView>
          {columns.map((column) => (
            <View key={column.stage} ref={domClass(column.stage === active.stage ? "bcol is-on" : "bcol")} {...{ dataSet: { stage: column.stage } }} style={{ display: column.stage === active.stage ? "flex" : "none", gap: theme.space[2] }}>
              {column.cards.map((card) => (
                <BoardCardItem key={card.id} card={card} current={currentId === card.id} busy={busyCard === card.id} write={write} onSelect={onSelect} onAct={(payload) => act(card.id, payload)} />
              ))}
            </View>
          ))}
        </View>
      ) : null}
      <FilterPickerDialog
        open={picker !== null}
        title={picker === "agent" ? "Agent" : picker === "type" ? "Type" : "Epic"}
        options={pickerOptions}
        selected={pickerSelected}
        onApply={applyPicker}
        onClose={() => setPicker(null)}
      />
    </View>
  )
}
