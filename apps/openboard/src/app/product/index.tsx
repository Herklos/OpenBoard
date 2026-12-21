import { Redirect, useLocalSearchParams } from "expo-router"

export default function ProductIndex() {
  const { "#": _hash, ...params } = useLocalSearchParams()
  return <Redirect href={{ pathname: "/product/signals", params }} />
}
