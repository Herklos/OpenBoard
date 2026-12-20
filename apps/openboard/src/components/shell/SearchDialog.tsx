import { useEffect, useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import { useRouter } from "expo-router"
import type { BoardCard } from "@openboard/api"
import { Dialog } from "../ui"
import { useInstances } from "../../instances/context"
import { useTheme } from "../../theme"

type Hit = { id: string; title: string; href: string }

export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const router = useRouter()
  const [q, setQ] = useState("")
  const [hits, setHits] = useState<Hit[]>([])
  const [loaded, setLoaded] = useState(0)
  useEffect(() => {
    if (!open || Platform.OS !== "web") return
    const node = document.getElementById("search-q")
    if (!(node instanceof HTMLInputElement)) return
    const sync = () => setQ(node.value)
    node.addEventListener("input", sync)
    return () => node.removeEventListener("input", sync)
  }, [open])
  useEffect(() => {
    if (!open) return
    let live = true
    const load = () => {
      const ctrl = new AbortController()
      Promise.all([
        client.getBoard({ signal: ctrl.signal }),
        client.getContext({ signal: ctrl.signal }).catch(() => null),
      ]).then(([board, context]) => {
        if (!live) return
        const cards = [...board.columns, ...board.offscreen.columns].flatMap((column) => column.cards)
        const notes = context?.notes ?? []
        const rows: Hit[] = [
          ...cards.map((card: BoardCard) => ({ id: card.id, title: card.title, href: `/board?card=${encodeURIComponent(card.id)}` })),
          ...notes.map((note) => ({ id: note.id, title: note.title, href: "/product/context" })),
        ]
        setHits(rows)
        setLoaded(rows.length)
      }).catch(() => {})
      return ctrl
    }
    let ctrl = load()
    const timer = setInterval(() => {
      ctrl.abort()
      ctrl = load()
    }, 700)
    return () => {
      live = false
      ctrl.abort()
      clearInterval(timer)
    }
  }, [client, open])
  const needle = q.trim().toLowerCase()
  const shown = needle ? hits.filter((hit) => `${hit.id} ${hit.title}`.toLowerCase().includes(needle)) : hits.slice(0, 20)
  const go = (href: string) => {
    onClose()
    router.push(href)
  }
  if (!open) return null
  return (
    <Dialog open={open} onClose={onClose} title="Search" testID="search">
      {Platform.OS === "web" ? (
        <input
          id="search-q"
          aria-label="Search cards"
          placeholder="Search cards"
          autoFocus
          value={q}
          onInput={(event) => setQ((event.target as HTMLInputElement).value)}
          style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, padding: theme.space[2], color: theme.colors.ink, fontFamily: theme.fonts.sans }}
        />
      ) : (
        <TextInput
          nativeID="search-q"
          autoFocus
          value={q}
          onChangeText={setQ}
          accessibilityLabel="Search cards"
          placeholder="Search cards"
          placeholderTextColor={theme.colors.ink3}
          style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.control, padding: theme.space[2], color: theme.colors.ink, fontFamily: theme.fonts.sans }}
        />
      )}
      <Text style={{ color: theme.colors.ink2, fontFamily: theme.fonts.sans, marginTop: theme.space[2] }}>{`Searching ${loaded} loaded items`}</Text>
      <View style={{ marginTop: theme.space[2], gap: theme.space[1] }}>
        {shown.map((hit) => (
          Platform.OS === "web" ? (
            <button key={`${hit.href}:${hit.id}`} type="button" aria-label={`Open ${hit.id} ${hit.title}`} onClick={() => go(hit.href)} style={{ textAlign: "left", background: "transparent", border: 0, color: theme.colors.ink, fontFamily: theme.fonts.sans }}>
              {`${hit.id} ${hit.title}`}
            </button>
          ) : (
            <Pressable key={`${hit.href}:${hit.id}`} accessibilityRole="button" accessibilityLabel={`Open ${hit.id} ${hit.title}`} onPress={() => go(hit.href)}>
              <Text style={{ color: theme.colors.ink, fontFamily: theme.fonts.sans }}>{`${hit.id} ${hit.title}`}</Text>
            </Pressable>
          )
        ))}
      </View>
    </Dialog>
  )
}
