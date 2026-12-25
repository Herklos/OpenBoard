import { useEffect, useMemo, useRef, useState } from "react"
import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import { domClass } from "../web-attrs"
import type { BoardCard, BoardColumn, BoardEpicOption, BoardQuery } from "@openboard/api"
import { Button, Card, Dialog, EmptyState, ErrorState, Input, Pill, SkeletonBoard } from "../components/ui"
import { isOfflineStatus, offlinePageCopy } from "../components/ui/feedback/offline"
import { useShellMeta } from "../components/shell/shell-meta"
import { useInstances } from "../instances/context"
import { useTheme, useViewport } from "../theme"
import { ArchivedCardsStrip } from "./archive/ArchivedCardsStrip"
import { BoardCardItem } from "./card/BoardCardItem"
import { actionErrorMessage } from "./card-model"
import { FilterPickerDialog } from "./FilterPickerDialog"
import { applySearchResync, boardHasNoCards, buildFilterChips, DONE_PERIODS, extractCardJump, resolveExactIdJump, SCOPES, selectedPhoneStage, stageLabel } from "./model"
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

export function BoardView({ query, onQuery, onSelect, selectedCardId = null }: {
  query: Required<BoardQuery>
  onQuery: (next: Required<BoardQuery>) => void
  onSelect: (id: string) => void
  selectedCardId?: string | null
}) {
  const { theme } = useTheme()
  const { isPhone } = useViewport()
  const { client, status } = useInstances()
  const { write } = useShellMeta()
  const { data, loading, error, refresh } = useBoardData(query)
  const [text, setText] = useState(query.q)
  const [off, setOff] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyCard, setBusyCard] = useState<string | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [doneOpen, setDoneOpen] = useState(false)
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [hint, setHint] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const offline = isOfflineStatus(status)
  useEffect(() => { if (data) setLoadedOnce(true) }, [data])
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
    if (text.trim() === searchBase.current) return
    const handle = setTimeout(() => {
      const trimmed = text.trim(), current = queryRef.current
      if (trimmed === searchBase.current || trimmed === current.q) return
      onQueryRef.current({ ...current, q: trimmed })
    }, 250)
    return () => clearTimeout(handle)
  }, [text])

  const columns = useMemo(() => (!data ? [] as BoardColumn[] : off ? [...data.columns, ...data.offscreen.columns] : data.columns), [data, off])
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
      if (target?.closest("input, textarea, [contenteditable='true']") || event.metaKey || event.ctrlKey || event.altKey) return
      if (document.querySelector('[role="dialog"]') || target?.closest('[role="dialog"]')) return
      if (document.querySelector('[role="menu"]')) return
      const stages = columnsRef.current.map((column) => column.stage)
      const key = event.key
      if (phoneRef.current && (key === "ArrowRight" || key === "ArrowLeft")) {
        event.preventDefault()
        const delta = key === "ArrowRight" ? 1 : -1
        const index = Math.max(0, stages.indexOf(stageRef.current))
        const next = stages[index + delta]
        if (!next) return
        setPicked(next)
        setCurrentId(columnsRef.current.find((column) => column.stage === next)?.cards[0]?.id ?? null)
        return
      }
      if (window.matchMedia("(pointer: coarse)").matches && window.innerWidth <= 479) return
      const rows = () => (window.innerWidth <= 479 ? columnsRef.current.filter((column) => column.stage === stageRef.current) : columnsRef.current).flatMap((column) => column.cards)
      if (key === "j" || key === "ArrowDown" || key === "k" || key === "ArrowUp") {
        event.preventDefault()
        const list = rows(), down = key === "j" || key === "ArrowDown"
        setCurrentId((prev) => {
          const i = list.findIndex((card) => card.id === prev)
          return list[down ? Math.min(list.length - 1, Math.max(0, i + 1)) : Math.max(0, i < 0 ? 0 : i - 1)]?.id ?? prev
        })
        if (down) try { if (!sessionStorage.getItem("openboard-list-hint")) { sessionStorage.setItem("openboard-list-hint", "1"); setHint(true) } } catch { /* private */ }
      } else if (key === "Enter") {
        if (!document.activeElement?.matches(".bcard[aria-current='true'] a.st")) return
        event.preventDefault()
        setCurrentId((prev) => { if (prev) onSelectRef.current(prev); return prev })
      } else if (key === "Escape") setCurrentId(null)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])

  useEffect(() => {
    if (Platform.OS !== "web" || !currentId) return
    ;(document.querySelector(".bcard[aria-current='true'] a.st") as HTMLElement | null)?.focus()
  }, [currentId, stage])

  useEffect(() => {
    if (!data) return
    const jump = resolveExactIdJump(query.q, selectedCardId, jumpedQ.current)
    if (!jump) return
    const card = [...data.columns, ...data.offscreen.columns].flatMap((column) => column.cards)
      .find((item) => item.id.toLowerCase() === jump.toLowerCase())
    if (!card) return
    jumpedQ.current = query.q
    onSelectRef.current(card.id)
  }, [data, query.q, selectedCardId])

  const titles = useMemo(() => new Map((data?.options?.epics ?? []).map((epic) => [epic.id, epic.title])), [data])
  const chips = buildFilterChips(query, titles)
  const active = columns.find((column) => column.stage === stage) ?? columns[0]
  const boardEmpty = data !== null && boardHasNoCards(data.columns, data.offscreen)
  const c = theme.colors, ty = theme.typography, sp = theme.space
  const ink = { color: c.ink }
  const meta = { color: c.ink2, fontSize: ty.meta.fontSize }
  const gap2 = { gap: sp[2] }, gap3 = { gap: sp[3] }
  const row = { flexDirection: "row", alignItems: "center", ...gap2 } as const
  const between = { ...row, justifyContent: "space-between" } as const
  const err = { color: c.danger }
  const doneLabel = (period: typeof query.done) => period === "24h" ? "Last 24 hours" : period === "30d" ? "Last 30 days" : period === "all" ? "All time" : "Last 7 days"

  const act = async (cardId: string, payload: Record<string, unknown>) => {
    if (!write || busyRef.current) return
    busyRef.current = cardId
    setBusyCard(cardId)
    setActionError(null)
    try {
      const failed = actionErrorMessage(await client.postAction(payload))
      if (failed) setActionError(failed)
      else refresh()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Action failed")
    } finally {
      busyRef.current = null
      setBusyCard(null)
    }
  }

  const options = data?.options
  const pickerOptions = !options || !picker ? []
    : picker === "epic" ? epicOptions(options.epics, options.noEpic)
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
  const item = (card: BoardCard) => (
    <BoardCardItem key={card.id} card={card} current={currentId === card.id} busy={busyCard === card.id} write={write} onSelect={onSelect} onAct={(payload) => act(card.id, payload)} />
  )
  const filterBtn = (kind: Picker, label: string, value: string) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} {...{ dataSet: { filter: kind } }} onPress={() => setPicker(kind)}>
      <Pill tone={value ? "accent" : "neutral"}>{filterLabel(label, value)}</Pill>
    </Pressable>
  )
  const filterCount = chips.length + (query.blocked ? 1 : 0) + (query.scope !== "all" ? 1 : 0) + (query.archived ? 1 : 0)
  const chipRow = (
    <>
      <View ref={domClass("bv-row")} accessibilityRole="radiogroup">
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
      {options ? filterBtn("epic", "Epic", query.epic) : null}
      {options?.agents.length ? filterBtn("agent", "Agent", query.agent) : null}
      {options?.types.length ? filterBtn("type", "Type", query.type) : null}
      <Pressable accessibilityRole="switch" accessibilityState={{ checked: query.blocked }} aria-checked={query.blocked} onPress={() => onQuery({ ...query, blocked: !query.blocked })}>
        <Pill tone={query.blocked ? "warn" : "neutral"}>Blocked only</Pill>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Done ${query.done} column menu`} {...{ dataSet: { colMenu: "1" } }} onPress={() => setDoneOpen((value) => !value)}>
        <Pill tone="neutral">{`Done ${query.done}`}</Pill>
      </Pressable>
      <View {...{ dataSet: { doneLine: "1" } }}>
        <Pill tone="neutral">{query.done === "7d" ? "Last 7 days" : query.done === "all" ? "All time" : doneLabel(query.done)}</Pill>
      </View>
      <Pressable accessibilityRole="switch" accessibilityState={{ checked: query.archived }} aria-checked={query.archived} onPress={() => onQuery({ ...query, archived: !query.archived })}>
        <Pill tone={query.archived ? "accent" : "neutral"}>{data?.archivedCount ? `Archived (${data.archivedCount})` : "Archived"}</Pill>
      </Pressable>
      {data && data.offscreen.failed + data.offscreen.cancelled > 0 ? (
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: off }} aria-checked={off} onPress={() => setOff((value) => !value)}>
          <Pill tone={off ? "danger" : "neutral"}>{`Off-screen ${data.offscreen.failed + data.offscreen.cancelled}`}</Pill>
        </Pressable>
      ) : null}
    </>
  )

  return (
    <View {...{ dataSet: { board: "1" } }} {...(Platform.OS === "web" ? { "data-board": "1" } : null)} style={{ flex: 1, minWidth: 0, ...gap3 }}>
      <View ref={domClass("board-pad")} style={{ ...gap2, flexGrow: 0, flexShrink: 0, minWidth: 0 }}>
        <View ref={domClass("bv-countrow")}>
          <Text {...{ dataSet: { boardCount: "1" } }} style={meta}>{countLabel}</Text>
          {hint ? <Text ref={domClass("list-hint")} style={meta}>j k move · Enter open · ? all shortcuts</Text> : null}
        </View>
        <View ref={domClass("board-filters-row")}>
          <View ref={domClass("board-filter-field")}>
            <Input
              value={text}
              onChangeText={setText}
              accessibilityLabel="Filter by title, ID or tag"
              placeholder="Filter by title, ID or tag"
              onSubmitEditing={() => {
                const trimmed = text.trim()
                setText(trimmed)
                const jump = extractCardJump(trimmed)
                if (jump) onSelect(jump)
                onQuery({ ...query, q: trimmed })
              }}
            />
          </View>
          {isPhone ? (
            Platform.OS === "web" ? (
              <button type="button" className="board-filters-btn" data-filters-btn="1" aria-label={`Filters ${filterCount}`} onClick={() => setFiltersOpen(true)}>{`Filters · ${filterCount}`}</button>
            ) : (
              <Button variant="secondary" size="sm" accessibilityLabel={`Filters ${filterCount}`} onPress={() => setFiltersOpen(true)}>{`Filters · ${filterCount}`}</Button>
            )
          ) : (
            <View ref={domClass("board-chip-scroll")}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ ...gap2, alignItems: "center", paddingVertical: 2 }}>
                {chipRow}
              </ScrollView>
              {Platform.OS === "web" ? <div className="board-chip-fade" aria-hidden="true" /> : null}
            </View>
          )}
        </View>
        {doneOpen ? (
          <View ref={domClass("menu bv-wrap")} {...{ dataSet: { doneMenu: "1" } }}>
            <Text ref={domClass("bv-bold")} style={meta}>Done cards shown for</Text>
            {DONE_PERIODS.map((period) => (
              <Pressable key={period} accessibilityRole="menuitemradio" accessibilityState={{ checked: query.done === period }} {...{ dataSet: { donePeriod: period } }} onPress={() => { onQuery({ ...query, done: period }); setDoneOpen(false) }}>
                <Pill tone={query.done === period ? "accent" : "neutral"}>{`${doneLabel(period)}${data?.done?.counts?.[period] != null ? ` ${data.done.counts[period]}` : ""}`}</Pill>
              </Pressable>
            ))}
          </View>
        ) : null}
        {chips.length ? (
          <View ref={domClass("bv-wrap")}>
            {chips.map((chip) => (
              <Pressable key={chip.key} accessibilityRole="button" accessibilityLabel={`Clear ${chip.label}`} onPress={() => onQuery(dropChip(query, chip.kind, chip.value))}>
                <Pill>{`${chip.label} ×`}</Pill>
              </Pressable>
            ))}
          </View>
        ) : null}
        {actionError ? (
          <Card tone="danger">
            <View style={gap2}>
              <Text style={err}>{actionError}</Text>
              <Button variant="secondary" size="sm" onPress={() => setActionError(null)}>Dismiss</Button>
            </View>
          </Card>
        ) : null}
        {loading && !data && !(offline && !loadedOnce) ? <SkeletonBoard columns={isPhone ? 1 : 4} cards={3} /> : null}
        {error && offline && !loadedOnce ? ((q) => <EmptyState title={q.title} body={q.body} />)(offlinePageCopy({ hasLoaded: false })) : null}
        {error && !offline ? <ErrorState title="Could not load board" message={error} onRetry={refresh} /> : null}
        {query.archived && data ? <ArchivedCardsStrip cards={data.archived ?? []} write={write} busyId={busyCard} onSelect={onSelect} onRestore={(id) => { setBusyCard(id); void client.postAction({ action: "unarchive_card", id }).then((res) => { if (res.status >= 400) setActionError(actionErrorMessage(res)); else refresh() }, (e: unknown) => setActionError(e instanceof Error ? e.message : "Could not restore card.")).finally(() => setBusyCard(null)) }} /> : null}
        {!loading && boardEmpty && !query.archived ? (
          <EmptyState title="No cards match these filters" body="Try clearing a filter or broadening your search." />
        ) : null}
      </View>
      {data && !isPhone && !boardEmpty ? (
        <View style={{ flex: 1, position: "relative", minHeight: 0 }}>
          <ScrollView horizontal style={{ flex: 1 }} {...{ dataSet: { boardCols: "1" } }} contentContainerStyle={{ ...gap3, paddingBottom: sp[4], alignItems: "flex-start" }}>
            {columns.map((column) => (
              <View key={column.stage} ref={domClass("bcol")} {...{ dataSet: { stage: column.stage } }} style={gap2}>
                <View ref={domClass("bv-colhead")}>
                  <Text ref={domClass("bv-bold")} style={ink}>{`${stageLabel(column.stage)} ${column.cards.length}`}</Text>
                </View>
                <View style={{ ...gap2 }}>
                  {column.cards.length ? column.cards.map(item) : <Text ref={domClass("bv-empty")} style={meta}>Nothing here</Text>}
                </View>
              </View>
            ))}
          </ScrollView>
          {Platform.OS === "web" ? <div className="board-fade" aria-hidden="true" /> : null}
        </View>
      ) : null}
      {data && isPhone && active && !boardEmpty ? (
        <View ref={domClass("board-pad")} style={{ ...gap2, flex: 1, minWidth: 0, width: "100%" }}>
          <View {...{ dataSet: { colSwitch: "1" } }} {...(Platform.OS === "web" ? { "data-col-switch": "1" } : null)}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ ...gap2, alignItems: "center", paddingVertical: 2 }}>
              <View ref={domClass("bv-row")} accessibilityRole="tablist" style={Platform.OS !== "web" ? { flexDirection: "row", alignItems: "center", gap: sp[2] } : undefined}>
                {columns.map((column) => (
                  <Pressable key={column.stage} accessibilityRole="tab" {...{ dataSet: { col: column.stage } }} accessibilityLabel={`${stageLabel(column.stage)} (${column.cards.length})`} accessibilityState={{ selected: column.stage === active.stage }} aria-selected={column.stage === active.stage} onPress={() => setPicked(column.stage)}>
                    <Pill tone={column.stage === active.stage ? "accent" : "neutral"}>{`${stageLabel(column.stage)} (${column.cards.length})`}</Pill>
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          </View>
          <ScrollView style={{ flex: 1, width: "100%", minWidth: 0 }} contentContainerStyle={{ ...gap2, paddingBottom: sp[4], width: "100%", maxWidth: "100%" }}>
            {columns.map((column) => (
              <View
                key={column.stage}
                ref={domClass(column.stage === active.stage ? "bcol is-on" : "bcol")}
                {...{ dataSet: { stage: column.stage } }}
                style={{ display: column.stage === active.stage ? "flex" : "none", ...gap2, width: "100%", maxWidth: "100%", minWidth: 0 }}
              >
                {column.cards.length ? column.cards.map(item) : <Text style={meta}>Nothing here</Text>}
              </View>
            ))}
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
      <Dialog open={filtersOpen} title="Filters" onClose={() => setFiltersOpen(false)} asSheet testID="board-filters-sheet">
        <View {...{ dataSet: { filterSheet: "1" } }} {...(Platform.OS === "web" ? { "data-filter-sheet": "1" } : null)} style={{ ...gap2, paddingBottom: sp[3] }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ ...gap2, alignItems: "center", flexWrap: "wrap" }}>
            {chipRow}
          </ScrollView>
          <Button variant="secondary" size="sm" onPress={() => setFiltersOpen(false)}>Done</Button>
        </View>
      </Dialog>
    </View>
  )
}
