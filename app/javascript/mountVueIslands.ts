import { createApp, type Component } from 'vue'
import HelloStrava from './components/HelloStrava.vue'
import StravaBackfill from './components/StravaBackfill.vue'
import ActivityDetail from './components/ActivityDetail.vue'
import ActivityCompare from './components/ActivityCompare.vue'
import RoutesList from './components/RoutesList.vue'
import RouteBuilder from './components/RouteBuilder.vue'
import RouteNavigation from './components/RouteNavigation.vue'
import GpsSimulator from './components/GpsSimulator.vue'
import OfflineDownloader from './components/OfflineDownloader.vue'
import ImportFitActivity from './components/ImportFitActivity.vue'
import LiveShareView from './components/LiveShareView.vue'
import ImportFitLanding from './components/ImportFitLanding.vue'
import UserProfile from './components/UserProfile.vue'
import ProfileDialog from './components/ProfileDialog.vue'
import NewRouteButton from './components/NewRouteButton.vue'
import PwaInstall from './components/PwaInstall.vue'
import ChainWax from './components/ChainWax.vue'
import PartsWear from './components/PartsWear.vue'
import PerformanceAnalysis from './components/PerformanceAnalysis.vue'
import TodayPlanWidget from './components/TodayPlanWidget.vue'
import RefreshAll from './components/RefreshAll.vue'
import ResumeNavigation from './components/ResumeNavigation.vue'
import SharedRoutePreviewMap from './components/SharedRoutePreviewMap.vue'
import CompanionDashboard from './components/CompanionDashboard.vue'
import CompanionNavigateAction from './components/CompanionNavigateAction.vue'
import TrainingProgramsList from './components/TrainingProgramsList.vue'
import AdminSyncs from './components/AdminSyncs.vue'
import AdminMaintenance from './components/AdminMaintenance.vue'
import SharedRouteFitButton from './components/SharedRouteFitButton.vue'
import FriendsPage from './components/FriendsPage.vue'
import FriendsFeedWidget from './components/FriendsFeedWidget.vue'
import TrainingProgramBuilder from './components/TrainingProgramBuilder.vue'

const registry: Record<string, Component> = {
  AdminSyncs,
  AdminMaintenance,
  HelloStrava,
  StravaBackfill,
  ActivityDetail,
  ActivityCompare,
  RoutesList,
  RouteBuilder,
  RouteNavigation,
  GpsSimulator,
  OfflineDownloader,
  ImportFitActivity,
  LiveShareView,
  ImportFitLanding,
  UserProfile,
  ProfileDialog,
  NewRouteButton,
  PwaInstall,
  ChainWax,
  PartsWear,
  PerformanceAnalysis,
  TodayPlanWidget,
  RefreshAll,
  ResumeNavigation,
  SharedRoutePreviewMap,
  SharedRouteFitButton,
  CompanionDashboard,
  CompanionNavigateAction,
  TrainingProgramsList,
  TrainingProgramBuilder,
  FriendsPage,
  FriendsFeedWidget,
}

export function mountVueIslands(): void {
  const nodes = document.querySelectorAll<HTMLElement>('[data-vue-component]')
  nodes.forEach((el) => {
    const name = el.dataset.vueComponent
    if (!name) return
    const Component = registry[name]
    if (!Component) {
      console.warn(`[vue-islands] Unknown component: ${name}`)
      return
    }
    const props = el.dataset.vueProps ? JSON.parse(el.dataset.vueProps) as Record<string, unknown> : {}
    createApp(Component, props).mount(el)
  })
}
