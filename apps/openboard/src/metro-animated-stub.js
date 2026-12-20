/**
 * Web-only Animated stand-in. OpenBoard does not animate on web; react-native-screens
 * and expo-router Toast only need createAnimatedComponent / Value / timing / View.
 * Keeps the full react-native-web Animated graph out of the Expo web bundle.
 */
import React from "react"
import Image from "react-native-web/dist/exports/Image"
import ScrollView from "react-native-web/dist/exports/ScrollView"
import Text from "react-native-web/dist/exports/Text"
import View from "react-native-web/dist/exports/View"

class Value {
  constructor(value = 0) {
    this._value = value
  }
  setValue(value) {
    this._value = value
  }
  setOffset() {}
  flattenOffset() {}
  extractOffset() {}
  addListener() {
    return "0"
  }
  removeListener() {}
  removeAllListeners() {}
  stopAnimation(callback) {
    callback?.(this._value)
  }
  resetAnimation(callback) {
    callback?.(this._value)
  }
  interpolate() {
    return this
  }
  animate() {}
  stopTracking() {}
  track() {}
  __getValue() {
    return this._value
  }
}

class ValueXY {
  constructor(valueIn = {}) {
    const value = valueIn || {}
    this.x = new Value(value.x ?? 0)
    this.y = new Value(value.y ?? 0)
  }
  setValue(next) {
    if (next.x !== undefined) this.x.setValue(next.x)
    if (next.y !== undefined) this.y.setValue(next.y)
  }
  setOffset() {}
  flattenOffset() {}
  extractOffset() {}
  stopAnimation(callback) {
    callback?.({ x: this.x.__getValue(), y: this.y.__getValue() })
  }
  resetAnimation(callback) {
    callback?.({ x: this.x.__getValue(), y: this.y.__getValue() })
  }
  addListener() {
    return "0"
  }
  removeListener() {}
  getLayout() {
    return { left: this.x, top: this.y }
  }
  getTranslateTransform() {
    return [{ translateX: this.x }, { translateY: this.y }]
  }
}

const empty = {
  start(callback) {
    callback?.({ finished: true })
  },
  stop() {},
  reset() {},
  _startNativeLoop() {},
  _isUsingNativeDriver() {
    return false
  },
}

function snap(value, config) {
  return {
    ...empty,
    start(callback) {
      if (value && typeof value.setValue === "function" && config && "toValue" in config) {
        value.setValue(config.toValue)
      }
      callback?.({ finished: true })
    },
  }
}

function createAnimatedComponent(Component) {
  return Component
}

const Animated = {
  Value,
  ValueXY,
  timing: snap,
  spring: snap,
  decay: () => empty,
  parallel: () => empty,
  sequence: () => empty,
  delay: () => empty,
  stagger: () => empty,
  loop: (animation) => animation || empty,
  event: () => () => {},
  createAnimatedComponent,
  View,
  Text,
  Image,
  ScrollView,
  FlatList: ScrollView,
  SectionList: ScrollView,
}

export default Animated
