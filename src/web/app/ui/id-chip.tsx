import { Spn } from "../log/dom.tsx"
export function IdChip({ id }: { id: string }) {
  return <Spn class="idchip">{id}</Spn>
}
