import { useEffect, useMemo, useRef, useState } from "react"
import { Pressable, ScrollView, Text, TextInput, View } from "react-native"
import type { BoardColumn, BoardEpicOption, BoardQuery } from "@openboard/api"
import { Button, Card, Pill } from "../components/ui"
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
  const { data, loading, error, refresh } = useBoardData(query)
  const [text, setText] = useState(query.q)
  const [off, setOff] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyCard, setBusyCard] = useState<string | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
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

  const cycleDone = () => {
    const index = DONE_PERIODS.indexOf(query.done)
    const done = DONE_PERIODS[(index + 1) % DONE_PERIODS.length] ?? "7d"
    onQuery({ ...query, done })
  }

  const act = async (cardId: string, payload: Record<string, unknown>) => {
    if (busyRef.current) return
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

  return (
    <View style={{ flex: 1, gap: theme.space[3] }}>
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
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space[2], alignItems: "center" }}>
        <View accessibilityRole="radiogroup" accessibilityLabel="Scope" style={{ flexDirection: "row", gap: theme.space[2], alignItems: "center" }}>
        {SCOPES.map(([id, label]) => {
          const on = query.scope === id
          const count = data?.counts[id] ?? (id === "all" ? data?.total ?? 0 : 0)
          return (
            <Pressable key={id} accessibilityRole="radio" accessibilityState={{ selected: on, checked: on }} aria-checked={on} onPress={() => onQuery({ ...query, scope: id })}>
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
        <Pressable accessibilityRole="button" onPress={cycleDone}>
          <Pill tone="neutral">{`Done ${query.done}`}</Pill>
        </Pressable>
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
            <View key={column.stage} style={{ width: 290, flexShrink: 0, flex: 1, height: "100%", gap: theme.space[2] }}>
              <Text style={{ ...ink, fontWeight: "700" }}>{`${stageLabel(column.stage)} ${column.cards.length}`}</Text>
              <ScrollView nestedScrollEnabled style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2], paddingBottom: theme.space[3] }}>
                {column.cards.length ? column.cards.map((card) => (
                  <BoardCardItem key={card.id} card={card} busy={busyCard === card.id} onSelect={onSelect} onAct={(payload) => act(card.id, payload)} />
                )) : <Text style={meta}>Nothing here</Text>}
              </ScrollView>
            </View>
          ))}
        </ScrollView>
      ) : null}
      {data && isPhone && active && !boardEmpty ? (
        <View style={{ gap: theme.space[2], flex: 1, height: "100%" }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space[2] }}>
            <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: theme.space[2] }}>
            {columns.map((column) => (
              <Pressable key={column.stage} accessibilityRole="tab" accessibilityLabel={`${stageLabel(column.stage)} (${column.cards.length})`} accessibilityState={{ selected: column.stage === active.stage }} aria-selected={column.stage === active.stage} onPress={() => setPicked(column.stage)}>
                <Pill tone={column.stage === active.stage ? "accent" : "neutral"}>{`${stageLabel(column.stage)} ${column.cards.length}`}</Pill>
              </Pressable>
            ))}
            </View>
          </ScrollView>
          <ScrollView nestedScrollEnabled style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2], paddingBottom: theme.space[6] }}>
            {active.cards.length ? active.cards.map((card) => (
              <BoardCardItem key={card.id} card={card} busy={busyCard === card.id} onSelect={onSelect} onAct={(payload) => act(card.id, payload)} />
            )) : <Text style={meta}>Nothing here</Text>}
          </ScrollView>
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
