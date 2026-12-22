/** Pull route screens into the shell graph so Metro keeps one shared chunk (better total gzip). */
import { ActivityView } from "../../activity/ActivityView"
import { AgentsView } from "../../agents/AgentsView"
import { BoardView } from "../../board/BoardView"
import { RoadmapView } from "../../board/RoadmapView"
import { NeedsView } from "../../needs/NeedsView"
import { ProductView } from "../../product/ProductView"
import { StatsView } from "../../product/StatsView"
import { FilesView } from "../../files/FilesView"
import { SettingsView } from "../../settings/SettingsView"
import { HomeDashboard } from "./HomeDashboard"

export const routeModules = {
  ActivityView,
  AgentsView,
  BoardView,
  RoadmapView,
  NeedsView,
  ProductView,
  StatsView,
  FilesView,
  SettingsView,
  HomeDashboard,
}
