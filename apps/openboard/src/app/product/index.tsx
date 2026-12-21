import { useEffect } from "react"
import { Platform } from "react-native"
import { Redirect, useLocalSearchParams } from "expo-router"

export default function ProductIndex() {
  const { "#": _hash, ...params } = useLocalSearchParams()
  useEffect(() => {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.location.replace(`/product/signals${window.location.search}`)
    }
  }, [])
  if (Platform.OS === "web") return null
  return <Redirect href={{ pathname: "/product/signals", params }} />
}
