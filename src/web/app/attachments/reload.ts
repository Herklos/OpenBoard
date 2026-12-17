import { useEffect } from "preact/hooks"
import { loadRecord, revision } from "../data.ts"

export function useRecordReload(id: string, setRecord: (row: Record<string, unknown> | null) => void): void {
  useEffect(() => {
    let stop = false
    void loadRecord(id).then((row) => { if (!stop && row) setRecord(row) }).catch(() => {})
    return () => { stop = true }
  }, [id, revision.value])
}
